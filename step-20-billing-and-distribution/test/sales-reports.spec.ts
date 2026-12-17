import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  checkConfirmationAuthority,
  prepareReportConfirmation,
  readReportConfirmation,
  reportConfirmationDecision,
  reportTasks,
} from "../src/report-tasks";
import { runMigrations } from "../scripts/migrate";
import { seedOrgFromDemo } from "../scripts/seed";
import {
  REPORT_PAGE_SIZE,
  checkPublishAuthority,
  countReportOrders,
  createReportId,
  formatReportStatusText,
  getReportApprovalState,
  getReportStatus,
  insertReport,
  markReportCurrentStep,
  markReportFailed,
  markReportRefused,
  markReportRunning,
  mergeReportPages,
  parseReportApprovalPayload,
  publishReportRow,
  readReportPage,
  saveReportSummary,
  type ReportPageResult,
  type SalesReportSummary,
} from "../src/sales-reports";
import {
  runInTenantTransaction,
  type QueryExecutor,
  type QueryResultRow,
} from "../src/db";
import type { TenantContext } from "../src/tenant";

const ORG_A = "org_report_a";
const ORG_B = "org_report_b";
const YEAR = 2026;
const USER_OWNER = "user_owner";
const USER_MEMBER = "user_member";
const REQUESTED_AT = "2026-12-20T12:00:00.000Z";

function wrapPglite(pg: PGlite): QueryExecutor {
  return {
    query: async <T extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: unknown[],
    ) => {
      if (!params || params.length === 0) {
        const results = await pg.exec(sql);
        const last = results[results.length - 1];
        return {
          rows: (last?.rows ?? []) as T[],
          rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
        };
      }
      const res = await pg.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
  };
}

let pg: PGlite;
let db: QueryExecutor;

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector } });
  db = wrapPglite(pg);
  await runMigrations(db);
  await db.query("INSERT INTO company_billing(org_id,plan_id) VALUES ($1,'pro'),($2,'pro')", [ORG_A, ORG_B]);
  await seedOrgFromDemo(db, ORG_A);
  await seedOrgFromDemo(db, ORG_B);
}, 60_000);

afterAll(async () => {
  await pg.close();
});

/** Runs fn as the least-privilege connector inside one company transaction. */
async function asConnector<T>(
  orgId: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  return runInTenantTransaction(db, orgId, async (tx) => {
    await tx.query("SET LOCAL ROLE stockroom_connector_step11");
    return fn(tx);
  });
}

/**
 * A D1 stand-in for the two membership lookups resolveTenantContext makes.
 * `members` maps "<orgId>|<userId>" to a role; a missing key means removed.
 */
function fakeD1(members: Record<string, string>): D1Database {
  return {
    prepare(sql: string) {
      let params: unknown[] = [];
      const statement = {
        bind: (...args: unknown[]) => {
          params = args;
          return statement;
        },
        first: async () => {
          if (sql.includes("FROM member")) {
            const [orgId, userId] = params as string[];
            const role = members[`${orgId}|${userId}`];
            return role ? { role } : null;
          }
          if (sql.includes("FROM tenants")) {
            return { tier: "shared", database_binding: "HYPERDRIVE" };
          }
          return null;
        },
      };
      return statement;
    },
  } as unknown as D1Database;
}

async function insertAndSaveReport(
  orgId: string,
  reportId: string,
  createdBy: string,
  year = YEAR,
): Promise<SalesReportSummary> {
  return asConnector(orgId, async (tx) => {
    await insertReport(tx, orgId, createdBy, reportId, year, REQUESTED_AT);
    await markReportRunning(tx, orgId, reportId, "starting");
    await markReportCurrentStep(tx, orgId, reportId, "reading-orders");

    const counts = await countReportOrders(tx, orgId, year, REQUESTED_AT);
    const pageCount = Math.ceil(counts.orders / REPORT_PAGE_SIZE);
    const pages: ReportPageResult[] = [];
    for (let page = 0; page < pageCount; page += 1) {
      pages.push(
        await readReportPage(
          tx,
          orgId,
          year,
          REQUESTED_AT,
          page,
          REPORT_PAGE_SIZE,
        ),
      );
    }

    const summary = mergeReportPages({
      reportId,
      year,
      currency: counts.currency,
      snapshotAt: REQUESTED_AT,
      generatedAt: "2026-12-20T12:00:05.000Z",
      pages,
    });
    await saveReportSummary(tx, orgId, reportId, createdBy, summary);
    return summary;
  });
}

describe("Step 14 report tasks", () => {
  const reply = { "confirm-report-range": { action: "accept", content: { confirmed: true } } };
  const caller: TenantContext = {
    orgId: ORG_A, userId: USER_MEMBER, role: "member", requestId: "req_tasks",
    tier: "shared", databaseBinding: "HYPERDRIVE",
  };

  async function waitingTask() {
    const taskId = crypto.randomUUID();
    await asConnector(ORG_A, async (tx) => {
      await insertReport(tx, ORG_A, USER_MEMBER, taskId, YEAR, REQUESTED_AT, YEAR - 1);
      await markReportRunning(tx, ORG_A, taskId, "starting");
      await prepareReportConfirmation(tx, ORG_A, taskId, 19);
    });
    return taskId;
  }

  function taskFixture(members: Record<string, string> = { [`${ORG_A}|${USER_MEMBER}`]: "member" }) {
    const terminate = vi.fn(async () => {});
    const sendEvent = vi.fn(async () => {});
    const get = vi.fn(async () => ({
      terminate, sendEvent, status: async () => ({ status: "waiting" }),
    }));
    const auth = fakeD1(members);
    const forCaller = (tenant = caller) => reportTasks(
      tenant, (fn) => asConnector(tenant.orgId, fn), { get }, auth,
    );
    return { auth, forCaller, get, sendEvent, terminate };
  }

  it("refuses cross-company get, cancel and update before touching the Workflow", async () => {
    const taskId = await waitingTask();
    const fixture = taskFixture();
    const otherCompany = fixture.forCaller({ ...caller, orgId: ORG_B, role: "owner" });
    for (const operation of [
      () => otherCompany.get(taskId),
      () => otherCompany.cancel(taskId),
      () => otherCompany.update(taskId, reply),
    ]) {
      await expect(operation()).rejects.toMatchObject({ code: -32602, message: "Task not found." });
    }
    expect(fixture.get).not.toHaveBeenCalled();
  });

  it("terminates the Workflow and fences publication when the requester cancels", async () => {
    const taskId = await waitingTask();
    const fixture = taskFixture();
    const tasks = fixture.forCaller();
    await tasks.cancel(taskId);
    expect(fixture.get).toHaveBeenCalledWith(taskId);
    expect(fixture.terminate).toHaveBeenCalledOnce();
    expect(await tasks.get(taskId)).toMatchObject({
      status: "cancelled", statusMessage: "Cancelled by the requester.",
    });
    const summary = mergeReportPages({ reportId: taskId, year: YEAR, pages: [], currency: "USD", snapshotAt: REQUESTED_AT });
    await asConnector(ORG_A, async (tx) => {
      await saveReportSummary(tx, ORG_A, taskId, USER_MEMBER, summary);
      await expect(publishReportRow(tx, ORG_A, taskId, USER_OWNER, null)).resolves.toBe("not_waiting");
    });
  });

  it("requires a real form decision from the starter and keeps the first answer", async () => {
    const taskId = await waitingTask();
    const fixture = taskFixture();
    const tasks = fixture.forCaller();
    const task = await tasks.get(taskId);
    expect(task.status).toBe("input_required");
    expect(task.statusMessage).toContain("24 months and 19 paid orders");
    expect(task.inputRequests?.["confirm-report-range"]).toMatchObject({ method: "elicitation/create" });
    const teammate = fixture.forCaller({ ...caller, userId: USER_OWNER, role: "owner" });
    await expect(teammate.update(taskId, reply)).rejects.toMatchObject({ code: -32602 });
    await tasks.update(taskId, reply);
    await tasks.update(taskId, { "confirm-report-range": { action: "decline" } });
    expect(fixture.sendEvent).toHaveBeenCalledWith({ type: "report-range-confirmation", payload: {} });
    expect(await asConnector(ORG_A, (tx) => readReportConfirmation(tx, ORG_A, taskId))).toBe(true);
    expect((await tasks.get(taskId)).status).toBe("working");
  });

  it("cancels a waiting task when the requester loses membership", async () => {
    const taskId = await waitingTask();
    const memberKey = `${ORG_A}|${USER_MEMBER}`;
    const members: Record<string, string> = { [memberKey]: "member" };
    const fixture = taskFixture(members);
    const tasks = fixture.forCaller();
    expect((await tasks.get(taskId)).status).toBe("input_required");
    await tasks.update(taskId, reply);
    const refusal = await reportConfirmationDecision({
      wait: async () => { delete members[memberKey]; },
      check: async () => ({
        member: await checkConfirmationAuthority(fixture.auth, caller),
        confirmed: await asConnector(ORG_A, (tx) => readReportConfirmation(tx, ORG_A, taskId)),
      }),
    });
    expect(refusal).toContain("no longer a company member");
    await expect(tasks.update(taskId, reply)).rejects.toMatchObject({ code: -32602 });
    await asConnector(ORG_A, (tx) => markReportRefused(tx, ORG_A, taskId, refusal!));
    const admin = fixture.forCaller({ ...caller, userId: USER_OWNER, role: "owner" });
    expect(await admin.get(taskId)).toMatchObject({ status: "cancelled", statusMessage: refusal });
  });

  it("returns a published report as the terminal tool result with all calendar months", async () => {
    const taskId = await waitingTask();
    const summary = mergeReportPages({ reportId: taskId, year: YEAR, firstYear: YEAR - 1, pages: [], currency: "USD", snapshotAt: REQUESTED_AT });
    expect(summary.months).toHaveLength(24);
    expect(summary.months[0]?.month).toBe("2025-01");
    expect(summary.months.at(-1)?.month).toBe("2026-12");
    await asConnector(ORG_A, async (tx) => {
      await saveReportSummary(tx, ORG_A, taskId, USER_MEMBER, summary);
      await publishReportRow(tx, ORG_A, taskId, USER_OWNER, null);
    });
    expect(await taskFixture().forCaller().get(taskId)).toMatchObject({
      status: "completed", result: { structuredContent: { reportId: taskId, reports: [{ summary }] } },
    });
  });
});

describe("Step 13 report identity and approval payloads", () => {
  it("makes unique, prefixed report ids", () => {
    const ids = new Set(
      Array.from({ length: 50 }, () => createReportId()),
    );
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(/^rep_[0-9a-f]{16}$/);
    }
  });

  it("accepts a valid approval and rejects malformed events", () => {
    expect(
      parseReportApprovalPayload({
        approved: true,
        approverId: "user_owner",
        note: "Looks right",
        decidedAt: "2026-12-20T12:00:00.000Z",
      }),
    ).toMatchObject({ approved: true, approverId: "user_owner" });

    expect(parseReportApprovalPayload({ approved: "yes", approverId: "x" })).toBeNull();
    expect(parseReportApprovalPayload({ approved: true, approverId: "" })).toBeNull();
    expect(parseReportApprovalPayload({ approverId: "user_owner" })).toBeNull();
    expect(parseReportApprovalPayload(null)).toBeNull();
  });
});

describe("Step 13 report paging and summary", () => {
  it("counts only paid orders that have lines", async () => {
    const counts = await asConnector(ORG_A, (tx) =>
      countReportOrders(tx, ORG_A, YEAR, REQUESTED_AT),
    );

    const direct = await asConnector(ORG_A, (tx) =>
      tx.query<{ orders: number }>(
        `SELECT COUNT(*)::int AS orders
         FROM orders o
         WHERE o.org_id = $1
           AND o.order_date >= $2::date
           AND o.order_date < $3::date
           AND o.status = 'paid'
           AND EXISTS (
             SELECT 1 FROM order_items oi
             WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id
           )`,
        [ORG_A, `${YEAR}-01-01`, `${YEAR + 1}-01-01`],
      ),
    );

    expect(counts.orders).toBe(direct.rows[0]?.orders);
    expect(counts.orders).toBeGreaterThan(0);
    expect(counts.currency).toBe("USD");
  });

  it("pages without dropping or duplicating orders, then merges the same totals", async () => {
    const pageSize = 3;
    const expected = await asConnector(ORG_A, async (tx) => {
      const counts = await countReportOrders(tx, ORG_A, YEAR, REQUESTED_AT);
      const direct = await tx.query<{
        orders: number;
        units: number;
        revenue: string;
      }>(
        `SELECT
           COUNT(DISTINCT o.order_id)::int AS orders,
           COALESCE(SUM(oi.quantity), 0)::int AS units,
           COALESCE(SUM(oi.quantity * oi.unit_price), 0)::text AS revenue
         FROM orders o
         JOIN order_items oi
           ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         WHERE o.org_id = $1
           AND o.order_date >= $2::date
           AND o.order_date < $3::date
           AND o.status = 'paid'`,
        [ORG_A, `${YEAR}-01-01`, `${YEAR + 1}-01-01`],
      );
      return { counts, aggregate: direct.rows[0] };
    });

    const pages: ReportPageResult[] = await asConnector(ORG_A, async (tx) => {
      const count = Math.ceil(expected.counts.orders / pageSize);
      const results: ReportPageResult[] = [];
      for (let page = 0; page < count; page += 1) {
        results.push(
          await readReportPage(tx, ORG_A, YEAR, REQUESTED_AT, page, pageSize),
        );
      }
      return results;
    });

    expect(pages.length).toBeGreaterThan(1);
    expect(pages.length).toBe(
      Math.ceil(expected.counts.orders / pageSize),
    );

    const seenOrders = pages.reduce((sum, page) => sum + page.orderCount, 0);
    expect(seenOrders).toBe(expected.counts.orders);

    const summary = mergeReportPages({
      reportId: "rep_paging",
      year: YEAR,
      currency: expected.counts.currency,
      snapshotAt: REQUESTED_AT,
      generatedAt: "2026-12-20T12:00:05.000Z",
      pages,
    });

    expect(summary.totals.orders).toBe(expected.aggregate?.orders);
    expect(summary.totals.units).toBe(expected.aggregate?.units);
    expect(summary.totals.revenue).toBeCloseTo(
      Number(expected.aggregate?.revenue),
      2,
    );
    expect(summary.months).toHaveLength(12);
    expect(summary.months.reduce((sum, month) => sum + month.orders, 0)).toBe(
      summary.totals.orders,
    );
    expect(summary.topProducts.length).toBeLessThanOrEqual(5);
    expect(summary.topCustomers.length).toBeLessThanOrEqual(5);
    expect(summary.topProducts[0]?.revenue).toBeGreaterThan(0);
  });

  it("uses the snapshot cutoff so orders created later do not change a report", async () => {
    // The cutoff must be the real time before the insert, not a future date,
    // or the new row's created_at would still fall inside it.
    const snapshotBefore = new Date().toISOString();
    const before = await asConnector(ORG_A, (tx) =>
      countReportOrders(tx, ORG_A, YEAR, snapshotBefore),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    await asConnector(ORG_A, async (tx) => {
      const refs = await tx.query<{
        customer_id: string;
        product_id: string;
      }>(
        `SELECT
           (SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1) AS customer_id,
           (SELECT product_id FROM products WHERE org_id = $1 ORDER BY product_id LIMIT 1) AS product_id`,
        [ORG_A],
      );
      const ref = refs.rows[0];
      if (!ref?.customer_id || !ref?.product_id) {
        throw new Error("Seed data is missing a customer or product.");
      }
      await tx.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, 'ord_after_snapshot', $2, $3::date, 'paid')`,
        [ORG_A, ref.customer_id, `${YEAR}-12-31`],
      );
      await tx.query(
        `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, 'ord_after_snapshot', 1, $2, 1, 10.00)`,
        [ORG_A, ref.product_id],
      );
    });

    const afterOldSnapshot = await asConnector(ORG_A, (tx) =>
      countReportOrders(tx, ORG_A, YEAR, snapshotBefore),
    );
    const afterNewSnapshot = await asConnector(ORG_A, (tx) =>
      countReportOrders(tx, ORG_A, YEAR, new Date().toISOString()),
    );

    expect(afterOldSnapshot.orders).toBe(before.orders);
    expect(afterNewSnapshot.orders).toBe(before.orders + 1);
  });
});

describe("Step 13 report lifecycle", () => {
  it("saves idempotently, publishes once, and keeps terminal states closed", async () => {
    const reportId = createReportId();
    const summary = await insertAndSaveReport(ORG_A, reportId, USER_MEMBER);

    const waiting = await asConnector(ORG_A, (tx) =>
      getReportStatus(tx, ORG_A, USER_MEMBER, false, reportId),
    );
    expect(waiting.reports).toHaveLength(1);
    expect(waiting.reports[0]?.status).toBe("waiting_for_approval");
    expect(waiting.reports[0]?.summary?.totals.orders).toBe(summary.totals.orders);

    // A retried save step rewrites the same row, never a second one.
    await asConnector(ORG_A, (tx) =>
      saveReportSummary(tx, ORG_A, reportId, USER_MEMBER, summary),
    );
    const stillOne = await asConnector(ORG_A, (tx) =>
      getReportStatus(tx, ORG_A, USER_MEMBER, false, reportId),
    );
    expect(stillOne.reports).toHaveLength(1);

    const first = await asConnector(ORG_A, (tx) =>
      publishReportRow(tx, ORG_A, reportId, USER_OWNER, "Ship it"),
    );
    expect(first).toBe("published");

    const second = await asConnector(ORG_A, (tx) =>
      publishReportRow(tx, ORG_A, reportId, USER_OWNER, "Ship it"),
    );
    expect(second).toBe("already_published");

    // Even if the save step replays after publishing, it cannot reopen it.
    await asConnector(ORG_A, (tx) =>
      saveReportSummary(tx, ORG_A, reportId, USER_MEMBER, summary),
    );
    const published = await asConnector(ORG_A, (tx) =>
      getReportApprovalState(tx, ORG_A, reportId),
    );
    expect(published).toMatchObject({
      status: "published",
      approvalStatus: "approved",
    });
  });

  it("records a declined report as refused and refuses to publish it", async () => {
    const reportId = createReportId();
    await insertAndSaveReport(ORG_A, reportId, USER_MEMBER);

    await asConnector(ORG_A, (tx) =>
      markReportRefused(
        tx,
        ORG_A,
        reportId,
        "The manager declined the report.",
        "declined",
      ),
    );

    const state = await asConnector(ORG_A, (tx) =>
      getReportApprovalState(tx, ORG_A, reportId),
    );
    expect(state).toMatchObject({
      status: "refused",
      approvalStatus: "declined",
    });

    const publish = await asConnector(ORG_A, (tx) =>
      publishReportRow(tx, ORG_A, reportId, USER_OWNER, null),
    );
    expect(publish).toBe("not_waiting");
  });

  it("marks a failed report and keeps it out of approval", async () => {
    const reportId = createReportId();
    await asConnector(ORG_A, async (tx) => {
      await insertReport(tx, ORG_A, USER_MEMBER, reportId, YEAR, REQUESTED_AT);
      await markReportFailed(tx, ORG_A, reportId, "The Workflow run failed.");
    });

    const status = await asConnector(ORG_A, (tx) =>
      getReportStatus(tx, ORG_A, USER_MEMBER, false, reportId),
    );
    expect(status.reports[0]?.status).toBe("failed");
    expect(status.reports[0]?.refusalReason).toContain("failed");
  });
});

describe("Step 13 report visibility and cross-company isolation", () => {
  it("shows a member only their own reports, but an admin sees the company's", async () => {
    const reportId = createReportId();
    await insertAndSaveReport(ORG_A, reportId, USER_MEMBER);

    const otherMember = await asConnector(ORG_A, (tx) =>
      getReportStatus(tx, ORG_A, "user_someone_else", false, reportId),
    );
    expect(otherMember.reports).toHaveLength(0);

    const admin = await asConnector(ORG_A, (tx) =>
      getReportStatus(tx, ORG_A, USER_OWNER, true, reportId),
    );
    expect(admin.reports).toHaveLength(1);

    const owner = await asConnector(ORG_A, (tx) =>
      getReportStatus(tx, ORG_A, USER_MEMBER, false, reportId),
    );
    expect(owner.reports).toHaveLength(1);
  });

  it("cannot read the same report from another company", async () => {
    const reportId = createReportId();
    await insertAndSaveReport(ORG_A, reportId, USER_MEMBER);

    const otherCompany = await asConnector(ORG_B, (tx) =>
      getReportStatus(tx, ORG_B, USER_MEMBER, true, reportId),
    );
    expect(otherCompany.reports).toHaveLength(0);

    const state = await asConnector(ORG_B, (tx) =>
      getReportApprovalState(tx, ORG_B, reportId),
    );
    expect(state).toBeNull();
  });

  it("formats a status that names the report and its approval state", async () => {
    const reportId = createReportId();
    await insertAndSaveReport(ORG_A, reportId, USER_MEMBER);

    const result = await asConnector(ORG_A, (tx) =>
      getReportStatus(tx, ORG_A, USER_MEMBER, false, reportId),
    );
    const text = formatReportStatusText(result);
    expect(text).toContain(reportId);
    expect(text).toContain("waiting_for_approval");
    expect(text).toContain("Totals:");
  });
});

describe("Step 13 publish authority", () => {
  it("accepts a current admin approving for a current member", async () => {
    const d1 = fakeD1({
      [`${ORG_A}|${USER_OWNER}`]: "owner",
      [`${ORG_A}|${USER_MEMBER}`]: "member",
    });
    const authority = await checkPublishAuthority(d1, {
      orgId: ORG_A,
      approverId: USER_OWNER,
      starterId: USER_MEMBER,
      requestId: "req_authority_ok",
    });
    expect(authority.ok).toBe(true);
  });

  it("refuses when the approver was removed or demoted while the run waited", async () => {
    const removed = await checkPublishAuthority(
      fakeD1({ [`${ORG_A}|${USER_MEMBER}`]: "member" }),
      {
        orgId: ORG_A,
        approverId: USER_OWNER,
        starterId: USER_MEMBER,
        requestId: "req_authority_removed",
      },
    );
    expect(removed.ok).toBe(false);
    if (!removed.ok) {
      expect(removed.reason).toContain("no longer a member");
    }

    const demoted = await checkPublishAuthority(
      fakeD1({
        [`${ORG_A}|${USER_OWNER}`]: "member",
        [`${ORG_A}|${USER_MEMBER}`]: "member",
      }),
      {
        orgId: ORG_A,
        approverId: USER_OWNER,
        starterId: USER_MEMBER,
        requestId: "req_authority_demoted",
      },
    );
    expect(demoted.ok).toBe(false);
    if (!demoted.ok) {
      expect(demoted.reason).toContain("no longer an admin");
    }
  });

  it("refuses when the starter left the company", async () => {
    const authority = await checkPublishAuthority(
      fakeD1({ [`${ORG_A}|${USER_OWNER}`]: "owner" }),
      {
        orgId: ORG_A,
        approverId: USER_OWNER,
        starterId: USER_MEMBER,
        requestId: "req_authority_starter",
      },
    );
    expect(authority.ok).toBe(false);
    if (!authority.ok) {
      expect(authority.reason).toContain("who started the report");
    }
  });
});
