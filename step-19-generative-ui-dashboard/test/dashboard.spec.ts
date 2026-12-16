import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { seedOrgFromDemo } from "../scripts/seed";
import {
  runInTenantTransaction,
  type QueryExecutor,
  type QueryResultRow,
} from "../src/db";
import {
  DASHBOARD_INTENTS,
  KPI_METRICS,
  buildDashboardComposition,
  buildKpisComposition,
  formatDashboardText,
  parseDashboardInput,
} from "../src/dashboard";

const ORG_A = "org_dashboard_a";
const ORG_B = "org_dashboard_b";
const USER_A = "user_dashboard_a";
const LEAK_MARKER = "Leak Marker Foods";

let pg: PGlite;
let db: QueryExecutor;

function wrapPglite(client: PGlite): QueryExecutor {
  return {
    query: async <T extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: unknown[],
    ) => {
      if (!params || params.length === 0) {
        const results = await client.exec(sql);
        const last = results[results.length - 1];
        return {
          rows: (last?.rows ?? []) as T[],
          rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
        };
      }
      const res = await client.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
  };
}

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector } });
  db = wrapPglite(pg);
  await runMigrations(db);
  await seedOrgFromDemo(db, ORG_A);
  await seedOrgFromDemo(db, ORG_B);

  // The query tests above run as the owner, but dashboard composition still
  // only sees a company through its tenant transaction and org-scoped SQL.
  await runInTenantTransaction(db, ORG_A, async (tx) => {
    await tx.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold)
       VALUES ($1, 'USD', 7, 1000)
       ON CONFLICT (org_id) DO NOTHING`,
      [ORG_A],
    );
    await tx.query(
      `INSERT INTO imports (org_id, import_id, created_by, source_name, total_rows, status)
       VALUES ($1, 'imp_a1', $2, 'november.csv', 3, 'completed')`,
      [ORG_A, USER_A],
    );
    await tx.query(
      `INSERT INTO import_rows (org_id, import_id, row_no, status, reason)
       VALUES ($1, 'imp_a1', 1, 'done', NULL), ($1, 'imp_a1', 2, 'done', NULL), ($1, 'imp_a1', 3, 'failed', 'bad product')`,
      [ORG_A],
    );
    await tx.query(
      `INSERT INTO sales_reports (org_id, report_id, created_by, report_year, status, snapshot_at, summary, approval_status)
       VALUES ($1, 'rep_a1', $2, 2026, 'published', '2026-12-01T00:00:00Z',
         $3::jsonb, 'approved')`,
      [
        ORG_A,
        USER_A,
        JSON.stringify({
          reportId: "rep_a1",
          year: 2026,
          currency: "USD",
          snapshotAt: "2026-12-01T00:00:00Z",
          generatedAt: "2026-12-01T00:00:00Z",
          totals: { orders: 1, units: 2, revenue: 100 },
          months: [{ month: "2026-11", orders: 1, units: 2, revenue: 100 }],
          topProducts: [{ productId: "prod_a", name: "Widget A", units: 2, revenue: 100 }],
          topCustomers: [{ customerId: "cust_a", name: "Customer A", orders: 1, units: 2, revenue: 100 }],
        }),
      ],
    );
  });

  await runInTenantTransaction(db, ORG_B, async (tx) => {
    await tx.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'cust_leak', $2, 'leak-marker@example.test', 'Lahore')`,
      [ORG_B, LEAK_MARKER],
    );
  });
});

afterAll(async () => {
  await pg.close();
});

function depsFor(orgId: string, role = "owner") {
  return { db, orgId, userId: USER_A, role };
}

describe("Step 19 composable dashboard composition", () => {
  it("accepts only approved block types and falls back to text on invalid layouts", () => {
    const parsed = parseDashboardInput({
      title: "Quarter review",
      blocks: [
        { type: "kpi", metrics: ["revenue", "paid_orders"] },
        { type: "chart", groupBy: "month" },
        { type: "table", source: "orders", status: "paid", limit: 5 },
      ],
    });
    expect(parsed.ok).toBe(true);

    const rejected = [
      { title: "HTML", blocks: [{ type: "html", content: "<script>alert(1)</script>" }] },
      { title: "Widget name", blocks: [{ type: "widget", name: "ui://evil/widget.html" }] },
      { title: "Caller rows", blocks: [{ type: "table", source: "orders", rows: [{ total: 999 }] }] },
      { title: "Tenant", orgId: ORG_B, blocks: [{ type: "kpi", metrics: ["revenue"] }] },
      { title: "Too many", blocks: Array.from({ length: 6 }, () => ({ type: "kpi", metrics: ["revenue"] })) },
      { title: "Bad metric", blocks: [{ type: "kpi", metrics: ["margin_secret"] }] },
      { title: "Raw report", blocks: [{ type: "report", summary: { revenue: 1e9 } }] },
    ];
    for (const value of rejected) {
      const result = parseDashboardInput(value);
      expect(result.ok, JSON.stringify(value)).toBe(false);
      if (!result.ok) {
        expect(result.fallbackText).toMatch(/Could not render a composed dashboard/);
        expect(result.fallbackText).not.toContain("<script>");
      }
    }
  });

  it("composes KPIs, charts, tables and reports inside the caller's company only", async () => {
    const composition = await buildDashboardComposition(depsFor(ORG_A), {
      title: "November review",
      blocks: [
        {
          type: "kpi",
          metrics: ["revenue", "paid_orders", "average_order_value", "top_product", "pending_orders", "threshold_gap"],
        },
        { type: "chart", groupBy: "product", limit: 5 },
        { type: "table", source: "orders", status: "pending", limit: 5 },
      ],
    });

    expect(composition.orgId).toBe(ORG_A);
    expect(composition.viewerRole).toBe("owner");
    expect(composition.blocks.map((block) => block.kind)).toEqual(["kpi", "chart", "table"]);
    const text = formatDashboardText(composition);
    expect(text).toContain("November review");
    expect(text).not.toContain(ORG_B);
    expect(text).not.toContain(LEAK_MARKER);

    const all = JSON.stringify(composition);
    expect(all).not.toContain(ORG_B);
    expect(all).not.toContain(LEAK_MARKER);

    const kpi = composition.blocks[0];
    expect(kpi.kind).toBe("kpi");
    if (kpi.kind === "kpi") {
      expect(kpi.cards.map((card) => card.id)).toEqual([
        "revenue",
        "paid_orders",
        "average_order_value",
        "top_product",
        "pending_orders",
        "threshold_gap",
      ]);
      expect(kpi.cards.find((card) => card.id === "revenue")?.value).toMatch(/^USD /);
    }
  });

  it("omits customer contact details for members on the server", async () => {
    const owner = await buildKpisComposition(depsFor(ORG_A, "owner"), {
      metrics: ["top_customer", "top_customer_contact"],
    });
    const member = await buildKpisComposition(depsFor(ORG_A, "member"), {
      metrics: ["top_customer", "top_customer_contact"],
    });

    expect(JSON.stringify(owner)).toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    const memberCardIds =
      member.blocks[0]?.kind === "kpi"
        ? member.blocks[0].cards.map((card) => card.id)
        : [];
    expect(memberCardIds).toEqual(["top_customer"]);
    expect(JSON.stringify(member)).not.toMatch(/@example\.test/);
    expect(member.notes?.join(" ")).toContain("owners and admins");
  });

  it("reads a draft from the caller's Durable Object view and imports from the caller's rows", async () => {
    const composition = await buildDashboardComposition(
      {
        ...depsFor(ORG_A),
        draftView: {
          exists: true,
          draft: {
            draftId: "draft_1",
            customerId: "cust_01",
            orderDate: "2026-12-10",
            status: "pending",
            items: [{ productId: "prod_boxes", quantity: 2 }],
            createdAt: 1,
            updatedAt: 2,
          },
          itemCount: 1,
          totalUnits: 2,
          expiresAt: null,
          readyToSubmit: true,
          missing: [],
        },
      },
      {
        title: "My workspace",
        blocks: [
          { type: "table", source: "draft" },
          { type: "table", source: "imports" },
        ],
      },
    );

    const [draftBlock, importsBlock] = composition.blocks;
    expect(draftBlock?.kind).toBe("table");
    expect(importsBlock?.kind).toBe("table");
    if (draftBlock?.kind === "table") {
      expect(draftBlock.rows).toEqual([{ product_id: "prod_boxes", quantity: 2 }]);
      expect(draftBlock.note).toContain("Ready to submit");
    }
    if (importsBlock?.kind === "table") {
      expect(importsBlock.rows).toHaveLength(1);
      expect(importsBlock.rows[0]).toMatchObject({
        import_id: "imp_a1",
        source_name: "november.csv",
        status: "completed",
        rows_done: 2,
        rows_failed: 1,
        pending_rows: 0,
      });
    }

    // Another user's id never widens the imports query.
    const otherUser = await buildDashboardComposition(
      { ...depsFor(ORG_A), userId: "someone_else" },
      { title: "Imports", blocks: [{ type: "table", source: "imports" }] },
    );
    const otherBlock = otherUser.blocks[0];
    expect(otherBlock?.kind === "table" ? otherBlock.rows : []).toEqual([]);
  });

  it("shows a report block only for reports the caller may see", async () => {
    const owner = await buildDashboardComposition(depsFor(ORG_A, "owner"), {
      title: "Report",
      blocks: [{ type: "report", reportId: "rep_a1" }],
    });
    const block = owner.blocks[0];
    expect(block?.kind).toBe("report");
    if (block?.kind === "report") {
      expect(block.report?.status).toBe("published");
      expect(block.report?.summary?.totals.revenue).toBe(100);
    }

    const member = await buildDashboardComposition(
      { ...depsFor(ORG_A, "member"), userId: "user_other" },
      {
        title: "Report",
        blocks: [{ type: "report", reportId: "rep_a1" }],
      },
    );
    const memberBlock = member.blocks[0];
    expect(memberBlock?.kind === "report" ? memberBlock.report : "missing").toBeNull();

    const crossTenant = await buildDashboardComposition(depsFor(ORG_B), {
      title: "Report",
      blocks: [{ type: "report", reportId: "rep_a1" }],
    });
    const crossBlock = crossTenant.blocks[0];
    expect(crossBlock?.kind === "report" ? crossBlock.report : "missing").toBeNull();
  });

  it("includes the interactive form block without writing anything", async () => {
    const composition = await buildDashboardComposition(depsFor(ORG_A), {
      title: "New order",
      blocks: [{ type: "form" }],
    });
    expect(composition.blocks[0]).toMatchObject({ kind: "form" });
    expect(formatDashboardText(composition)).toContain("interactive order form");
  });

  it("maps ten unique example intents to real widgets, block families and skills", () => {
    expect(DASHBOARD_INTENTS).toHaveLength(10);
    expect(new Set(DASHBOARD_INTENTS.map((intent) => intent.id)).size).toBe(10);
    const blockFamilies = new Set(["kpi", "chart", "table", "report", "form"]);
    const widgetNames = new Set(["dashboard", "sales-chart", "orders-table", "order-form", "task-status"]);
    const intentsWithBlocks = DASHBOARD_INTENTS.filter((intent) => (intent.blocks ?? []).length > 0);
    expect(intentsWithBlocks).toHaveLength(7);
    for (const intent of DASHBOARD_INTENTS) {
      expect(intent.tools.length).toBeGreaterThan(0);
      expect(intent.widgets.length).toBeGreaterThan(0);
      for (const widget of intent.widgets) expect(widgetNames).toContain(widget);
      for (const block of intent.blocks ?? []) expect(blockFamilies).toContain(block);
      expect(KPI_METRICS).toContain("threshold_gap");
    }
  });
});
