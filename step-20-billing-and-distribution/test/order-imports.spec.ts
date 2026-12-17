import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { seedOrgFromDemo } from "../scripts/seed";
import {
  MAX_CSV_CHARS,
  MAX_IMPORT_ROWS,
  createImportId,
  getImportStatus,
  handleOrderImportBatch,
  handleOrderImportDlqBatch,
  insertImport,
  orderIdForImportRow,
  parseImportCsv,
  processImportMessage,
  validateImportRow,
  type OrderImportMessage,
  type ParsedImportRow,
} from "../src/order-imports";
import {
  runInTenantTransaction,
  type QueryExecutor,
  type QueryResultRow,
} from "../src/db";
import type { TenantContext } from "../src/tenant";

const ORG_A = "org_import_a";
const ORG_B = "org_import_b";
const HEADER = "customer_id,order_date,product_id,quantity,status";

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
  // Existing import scenarios run with a paid entitlement; the cancellation
  // scenario below explicitly removes it before delivering the queued batch.
  await db.query("INSERT INTO company_billing(org_id,plan_id) VALUES ($1,'pro'),($2,'pro')", [ORG_A, ORG_B]);
  await seedOrgFromDemo(db, ORG_A);
  await seedOrgFromDemo(db, ORG_B);
}, 30_000);

afterAll(async () => {
  await pg.close();
});

function callerFor(orgId: string, userId = "user_a"): TenantContext {
  return {
    orgId,
    userId,
    role: "owner",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: `req_${orgId}`,
  };
}

async function asConnector<T>(
  orgId: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  return runInTenantTransaction(db, orgId, async (tx) => {
    await tx.query("SET LOCAL ROLE stockroom_connector_step11");
    return fn(tx);
  });
}

function messageFor(
  orgId: string,
  importId: string,
  rows: ParsedImportRow[],
  userId = "user_a",
): OrderImportMessage {
  return {
    kind: "order-import",
    envelope: { orgId, userId, requestId: `req_${importId}` },
    importId,
    batchNo: 1,
    rows,
  };
}

function goodRow(rowNo: number, customerId: string, productId: string): ParsedImportRow {
  return {
    rowNo,
    customerId,
    orderDate: "2026-12-10",
    productId,
    quantity: "2",
    status: "paid",
  };
}

function fakeBatch(bodies: unknown[]): {
  batch: MessageBatch<unknown>;
  acks: number[];
  retries: number[];
} {
  const acks: number[] = [];
  const retries: number[] = [];
  const messages = bodies.map((body, index) => ({
    id: `msg_${index}`,
    timestamp: new Date(),
    body,
    ack: () => {
      acks.push(index);
    },
    retry: () => {
      retries.push(index);
    },
  }));
  return {
    batch: { queue: "test-queue", messages } as unknown as MessageBatch<unknown>,
    acks,
    retries,
  };
}

/**
 * A tiny D1 stand-in: chainable prepare().bind().first() for the two lookups
 * the queue handler makes (membership and the tenant's database binding).
 */
function fakeD1(memberRole: string | null): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind() {
          return {
            first: async () => {
              if (sql.includes("FROM member")) {
                return memberRole ? { role: memberRole } : null;
              }
              if (sql.includes("FROM tenants")) {
                return { tier: "shared", database_binding: "HYPERDRIVE" };
              }
              return null;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

describe("Step 13 CSV parsing and row validation", () => {
  it("maps a valid CSV and flags a row with the wrong number of cells", () => {
    const parsed = parseImportCsv(
      `${HEADER}\ncust_01,2026-12-10,prod_boxes,2,paid\ncust_02,2026-12-11\n`,
      "orders.csv",
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.sourceName).toBe("orders.csv");
    expect(parsed.totalRows).toBe(2);
    expect(parsed.rows[0]).toMatchObject({
      rowNo: 1,
      customerId: "cust_01",
      orderDate: "2026-12-10",
      productId: "prod_boxes",
      quantity: "2",
      status: "paid",
    });
    expect(parsed.rows[1].problem).toContain("has 2 column");
  });

  it("rejects a bad header, too many rows, and an oversized file", () => {
    expect(parseImportCsv("id,date\n1,2026-01-01", "x.csv").ok).toBe(false);

    const tooManyRows = Array.from(
      { length: MAX_IMPORT_ROWS + 1 },
      () => "cust_01,2026-12-10,prod_boxes,1,pending",
    ).join("\n");
    const tooMany = parseImportCsv(`${HEADER}\n${tooManyRows}`, "x.csv");
    expect(tooMany.ok).toBe(false);

    const huge = "a".repeat(MAX_CSV_CHARS + 1);
    expect(parseImportCsv(huge, "x.csv").ok).toBe(false);
  });

  it("validates the date, quantity, status and required ids", () => {
    expect(
      validateImportRow({
        rowNo: 1,
        customerId: "cust_01",
        orderDate: "2026-02-30",
        productId: "prod_boxes",
        quantity: "1",
        status: "paid",
      }).ok,
    ).toBe(false);
    expect(
      validateImportRow({
        rowNo: 1,
        customerId: "cust_01",
        orderDate: "2026-02-28",
        productId: "prod_boxes",
        quantity: "zero",
        status: "paid",
      }).ok,
    ).toBe(false);
    expect(
      validateImportRow({
        rowNo: 1,
        customerId: "",
        orderDate: "2026-02-28",
        productId: "prod_boxes",
        quantity: "1",
        status: "paid",
      }).ok,
    ).toBe(false);
    expect(
      validateImportRow({
        rowNo: 1,
        customerId: "cust_01",
        orderDate: "2026-02-28",
        productId: "prod_boxes",
        quantity: "1",
        status: "shipped",
      }).ok,
    ).toBe(false);
    expect(
      validateImportRow({
        rowNo: 1,
        customerId: "cust_01",
        orderDate: "2026-02-28",
        productId: "prod_boxes",
        quantity: "1",
        status: "",
      }),
    ).toMatchObject({ ok: true, value: { status: "pending" } });
  });
});

describe("Step 13 background import consumer", () => {
  it("writes good rows, records bad rows, and completes when every row has an outcome", async () => {
    const importId = createImportId();
    const caller = callerFor(ORG_A);
    const rows: ParsedImportRow[] = [
      goodRow(1, "cust_01", "prod_boxes"),
      {
        rowNo: 2,
        customerId: "cust_02",
        orderDate: "2026-12-11",
        productId: "prod_labels",
        quantity: "zero",
        status: "paid",
      },
      {
        rowNo: 3,
        customerId: "cust_missing",
        orderDate: "2026-12-12",
        productId: "prod_paper",
        quantity: "1",
        status: "pending",
      },
    ];

    const result = await asConnector(ORG_A, async (tx) => {
      await insertImport(
        tx,
        ORG_A,
        caller.userId,
        importId,
        "mixed.csv",
        rows.length,
      );
      return processImportMessage(tx, caller, messageFor(ORG_A, importId, rows));
    });

    expect(result).toMatchObject({
      outcome: "processed",
      rowsDone: 1,
      rowsFailed: 2,
    });

    const status = await asConnector(ORG_A, (tx) =>
      getImportStatus(tx, ORG_A, "user_a", importId),
    );
    expect(status.imports[0]).toMatchObject({
      status: "completed",
      totalRows: 3,
      rowsDone: 1,
      rowsFailed: 2,
      pendingRows: 0,
      finished: true,
    });
    expect(status.imports[0].failures.map((failure) => failure.rowNo)).toEqual([
      2, 3,
    ]);
  });

  it("processing the same batch twice does not create a second order", async () => {
    const importId = createImportId();
    const caller = callerFor(ORG_A);
    const firstBatch = messageFor(ORG_A, importId, [
      goodRow(1, "cust_01", "prod_boxes"),
      goodRow(2, "cust_02", "prod_labels"),
    ]);
    const secondBatch = messageFor(ORG_A, importId, [
      goodRow(3, "cust_03", "prod_paper"),
      goodRow(4, "cust_04", "prod_tape"),
    ]);

    const firstRun = await asConnector(ORG_A, async (tx) => {
      await insertImport(tx, ORG_A, caller.userId, importId, "retry.csv", 4);
      return processImportMessage(tx, caller, firstBatch);
    });
    expect(firstRun.rowsDone).toBe(2);

    const replay = await asConnector(ORG_A, (tx) =>
      processImportMessage(tx, caller, firstBatch),
    );
    expect(replay.rowsDone).toBe(2);

    const final = await asConnector(ORG_A, (tx) =>
      processImportMessage(tx, caller, secondBatch),
    );
    expect(final).toMatchObject({
      outcome: "processed",
      rowsDone: 4,
      rowsFailed: 0,
    });

    const order = await asConnector(ORG_A, (tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n
         FROM orders
         WHERE org_id = $1 AND order_id = $2`,
        [ORG_A, orderIdForImportRow(importId, 1)],
      ),
    );
    expect(order.rows[0].n).toBe(1);
  });

  it("does not let another company read or process the import", async () => {
    const importId = createImportId();
    const owner = callerFor(ORG_A);
    const outsider = callerFor(ORG_B, "user_b");
    const message = messageFor(ORG_A, importId, [
      goodRow(1, "cust_01", "prod_boxes"),
    ]);

    await asConnector(ORG_A, async (tx) => {
      await insertImport(tx, ORG_A, owner.userId, importId, "private.csv", 1);
      await processImportMessage(tx, owner, message);
    });

    const otherStatus = await asConnector(ORG_B, (tx) =>
      getImportStatus(tx, ORG_B, "user_b", importId),
    );
    expect(otherStatus.imports).toHaveLength(0);

    const otherRun = await asConnector(ORG_B, (tx) =>
      processImportMessage(tx, outsider, message),
    );
    expect(otherRun.outcome).toBe("missing");

    const ownerStatus = await asConnector(ORG_A, (tx) =>
      getImportStatus(tx, ORG_A, "user_a", importId),
    );
    expect(ownerStatus.imports[0].rowsDone).toBe(1);
  });
  it("refuses a message whose user does not match the import's creator", async () => {
    const importId = createImportId();
    const owner = callerFor(ORG_A, "user_a");
    const otherMember = callerFor(ORG_A, "user_other");
    await asConnector(ORG_A, (tx) =>
      insertImport(tx, ORG_A, owner.userId, importId, "other.csv", 1),
    );

    const result = await asConnector(ORG_A, (tx) =>
      processImportMessage(
        tx,
        otherMember,
        messageFor(
          ORG_A,
          importId,
          [goodRow(1, "cust_01", "prod_boxes")],
          otherMember.userId,
        ),
      ),
    );
    expect(result.outcome).toBe("refused");

    const ownerStatus = await asConnector(ORG_A, (tx) =>
      getImportStatus(tx, ORG_A, owner.userId, importId),
    );
    expect(ownerStatus.imports[0].status).toBe("refused");
    expect(ownerStatus.imports[0].refusalReason).toContain("does not match");

    const otherStatus = await asConnector(ORG_A, (tx) =>
      getImportStatus(tx, ORG_A, otherMember.userId, importId),
    );
    expect(otherStatus.imports).toHaveLength(0);
  });
});

describe("Step 13 queue wrapper and dead-letter handling", () => {
  it("stops remaining rows when authority is revoked between rows", async () => {
    const importId = createImportId(); const caller = callerFor(ORG_A);
    let checks = 0;
    const result = await asConnector(ORG_A, async (tx) => {
      await insertImport(tx, ORG_A, caller.userId, importId, "mid-run.csv", 2);
      return processImportMessage(tx, caller, messageFor(ORG_A, importId, [goodRow(1, "cust_01", "prod_boxes"), goodRow(2, "cust_01", "prod_boxes")]), async () => ++checks === 1);
    });
    expect(result.outcome).toBe("refused"); expect(result.rowsDone).toBe(1);
    const rows = await asConnector(ORG_A, (tx) => tx.query("SELECT order_id FROM orders WHERE org_id=$1 AND order_id=$2", [ORG_A, orderIdForImportRow(importId, 2)]));
    expect(rows.rows).toHaveLength(0);
  });
  it("refuses a queued import when its actor has a role without import permission", async () => {
    const importId = createImportId(); const caller = callerFor(ORG_A);
    await asConnector(ORG_A, (tx) => insertImport(tx, ORG_A, caller.userId, importId, "demoted.csv", 1));
    const run = fakeBatch([messageFor(ORG_A, importId, [goodRow(1, "cust_01", "prod_boxes")])]);
    await handleOrderImportBatch(run.batch, { DB: fakeD1("viewer") }, { overrideDb: db });
    const result = await asConnector(ORG_A, (tx) => getImportStatus(tx, ORG_A, caller.userId, importId));
    expect(result.imports[0].status).toBe("refused"); expect(result.imports[0].rowsDone).toBe(0);
  });
  it("billing attack 6: cancellation while an import is queued stops it before writing orders", async () => {
    const importId = createImportId(); const caller = callerFor(ORG_A);
    await asConnector(ORG_A, async (tx) => {
      await insertImport(tx, ORG_A, caller.userId, importId, "cancelled-subscription.csv", 1);
      await tx.query("UPDATE company_billing SET plan_id='free' WHERE org_id=$1", [ORG_A]);
    });
    try {
      const run = fakeBatch([messageFor(ORG_A, importId, [goodRow(1, "cust_01", "prod_boxes")])]);
      await handleOrderImportBatch(run.batch, { DB: fakeD1("owner") }, { overrideDb: db });
      const result = await asConnector(ORG_A, (tx) => getImportStatus(tx, ORG_A, caller.userId, importId));
      expect(result.imports[0]).toMatchObject({ status: "refused", rowsDone: 0 });
      const orders = await db.query("SELECT order_id FROM orders WHERE org_id=$1 AND order_id=$2", [ORG_A, orderIdForImportRow(importId, 1)]);
      expect(orders.rows).toHaveLength(0);
    } finally { await db.query("UPDATE company_billing SET plan_id='pro' WHERE org_id=$1", [ORG_A]); }
  });
  it("refuses an import when the user has been removed before the batch runs", async () => {
    const importId = createImportId();
    const caller = callerFor(ORG_A);
    await asConnector(ORG_A, (tx) =>
      insertImport(tx, ORG_A, caller.userId, importId, "removed.csv", 1),
    );

    const { batch, acks, retries } = fakeBatch([
      messageFor(ORG_A, importId, [goodRow(1, "cust_01", "prod_boxes")]),
    ]);
    await handleOrderImportBatch(batch, { DB: fakeD1(null) }, { overrideDb: db });

    expect(acks).toEqual([0]);
    expect(retries).toEqual([]);

    const status = await asConnector(ORG_A, (tx) =>
      getImportStatus(tx, ORG_A, "user_a", importId),
    );
    expect(status.imports[0].status).toBe("refused");
    expect(status.imports[0].refusalReason).toContain("no longer a member");
    expect(status.imports[0].rowsDone).toBe(0);
  });

  it("acknowledges a processed batch and records dead-lettered rows as failed", async () => {
    const importId = createImportId();
    const caller = callerFor(ORG_A);
    const first = messageFor(ORG_A, importId, [
      goodRow(1, "cust_01", "prod_boxes"),
    ]);
    await asConnector(ORG_A, async (tx) => {
      await insertImport(tx, ORG_A, caller.userId, importId, "dlq.csv", 2);
      await processImportMessage(tx, caller, first);
    });

    const main = fakeBatch([first]);
    await handleOrderImportBatch(main.batch, { DB: fakeD1("owner") }, {
      overrideDb: db,
    });
    expect(main.acks).toEqual([0]);

    const dlq = fakeBatch([
      messageFor(ORG_A, importId, [
        goodRow(1, "cust_01", "prod_boxes"),
        goodRow(2, "cust_02", "prod_labels"),
      ]),
    ]);
    await handleOrderImportDlqBatch(dlq.batch, { DB: fakeD1("owner") }, {
      overrideDb: db,
    });
    expect(dlq.acks).toEqual([0]);

    const status = await asConnector(ORG_A, (tx) =>
      getImportStatus(tx, ORG_A, "user_a", importId),
    );
    expect(status.imports[0]).toMatchObject({
      status: "completed",
      rowsDone: 1,
      rowsFailed: 1,
    });
    expect(status.imports[0].failures[0].reason).toContain(
      "failed after several retries",
    );
  });
});
