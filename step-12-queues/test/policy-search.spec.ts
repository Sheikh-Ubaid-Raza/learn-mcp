import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { embedCompanyPoliciesAndProducts } from "../scripts/embed";
import { runRetrievalEval } from "../scripts/eval-retrieval";
import { seedOrgFromDemo } from "../scripts/seed";
import { runInTenantTransaction, type QueryExecutor, type QueryResultRow } from "../src/db";
import {
  EMBEDDING_DIMENSIONS,
  assertEmbeddingDimensions,
  embedDeterministic,
} from "../src/embeddings";
import {
  BETA_WHOLESALE_ORG,
  DEFAULT_POLICY_BUNDLES,
  STOCKROOM_DEMO_ORG,
} from "../src/policies-data";
import {
  findProductsByMeaning,
  searchSalesPolicy,
  splitPolicyIntoPassages,
  upsertPolicyDocument,
} from "../src/policy-search";

const ORG_DEMO = STOCKROOM_DEMO_ORG;
const ORG_BETA = BETA_WHOLESALE_ORG;
const MARKER_TEXT =
  "Secret marker discount rule for a brand new customer in a hidden company.";

const embedder = { mode: "test" as const };

let pg: PGlite;
let db: QueryExecutor;

function wrapPglite(instance: PGlite): QueryExecutor {
  return {
    query: async <T extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: unknown[],
    ) => {
      if (!params || params.length === 0) {
        const results = await instance.exec(sql);
        const last = results[results.length - 1];
        return {
          rows: (last?.rows ?? []) as T[],
          rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
        };
      }
      const res = await instance.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
  };
}

async function asTenant<T>(
  orgId: string,
  fn: (tx: QueryExecutor) => Promise<T>,
): Promise<T> {
  return runInTenantTransaction(db, orgId, async (tx) => {
    await tx.query("SET LOCAL ROLE stockroom_connector_step11");
    return fn(tx);
  });
}

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector } });
  db = wrapPglite(pg);

  await runMigrations(db);
  // The demo company is seeded by migration 004; add the stricter second company.
  await seedOrgFromDemo(db, ORG_BETA);

  for (const bundle of DEFAULT_POLICY_BUNDLES) {
    await embedCompanyPoliciesAndProducts(
      db,
      bundle.orgId,
      bundle.documents,
      embedder,
    );
  }

  // A passage only the other company owns, so a leak is easy to spot.
  await runInTenantTransaction(db, ORG_BETA, (tx) =>
    tx.query(
      `INSERT INTO policy_documents (org_id, document_id, title)
       VALUES ($1, 'marker.md', 'Marker Policy')`,
      [ORG_BETA],
    ),
  );
  await runInTenantTransaction(db, ORG_BETA, async (tx) => {
    const [vectorValue] = embedDeterministic([MARKER_TEXT]);
    await tx.query(
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, 'marker.md', 1, $2, $3::vector)`,
      [ORG_BETA, MARKER_TEXT, `[${vectorValue.join(",")}]`],
    );
  });
}, 30_000);

afterAll(async () => {
  await pg.close();
});

describe("Step 12 search by meaning (pgvector)", () => {
  it("splits a document into one passage per rule, keeping the line number", () => {
    const passages = splitPolicyIntoPassages(
      "# Heading\n1. First rule\n\n2. Second rule\n# Another heading\n3. Third rule",
    );
    expect(passages).toEqual([
      { line: 2, content: "1. First rule" },
      { line: 4, content: "2. Second rule" },
      { line: 6, content: "3. Third rule" },
    ]);
  });

  it("fails loudly when an embedding does not have 1,024 dimensions", () => {
    expect(embedDeterministic(["discount for a new customer"])[0]).toHaveLength(
      EMBEDDING_DIMENSIONS,
    );
    expect(() => assertEmbeddingDimensions([[1, 2, 3]])).toThrow(/1024/);
    expect(() => assertEmbeddingDimensions([embedDeterministic(["ok"])[0]])).not.toThrow();
  });

  it("returns cited passages for the signed-in company", async () => {
    const result = await asTenant(ORG_DEMO, (tx) =>
      searchSalesPolicy(
        tx,
        ORG_DEMO,
        "Can I give a 15% discount to a new customer?",
        embedder,
      ),
    );

    expect(result.abstained).toBe(false);
    expect(result.passages[0]).toMatchObject({
      documentId: "discounts.md",
      line: 2,
      title: "Sales Discount Policy",
    });
    expect(result.passages[0].content).toContain("15%");
    expect(result.passages[0].similarity).toBeGreaterThan(0.45);
  });

  it("abstains instead of returning the closest wrong passage", async () => {
    const result = await asTenant(ORG_DEMO, (tx) =>
      searchSalesPolicy(
        tx,
        ORG_DEMO,
        "Do you offer drone delivery to the moon?",
        embedder,
      ),
    );

    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
    expect(result.message).toMatch(/do not cover this question/i);
  });

  it("never returns another company's passage, even with the connector role under RLS", async () => {
    const markerResult = await asTenant(ORG_DEMO, (tx) =>
      searchSalesPolicy(tx, ORG_DEMO, MARKER_TEXT, embedder),
    );
    expect(JSON.stringify(markerResult.passages)).not.toContain("marker.md");

    const ownPassages = await asTenant(ORG_DEMO, async (tx) => {
      const rows = await tx.query<{ org_id: string; document_id: string }>(
        `SELECT org_id, document_id FROM policy_passages`,
      );
      return rows.rows;
    });
    expect(ownPassages.length).toBeGreaterThan(0);
    expect(ownPassages.every((row) => row.org_id === ORG_DEMO)).toBe(true);
    expect(ownPassages.some((row) => row.document_id === "marker.md")).toBe(
      false,
    );
  });

  it("enforces forced RLS on the new tables and keeps the connector least-privileged", async () => {
    const rls = await db.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname IN ('policy_documents', 'policy_passages')
       ORDER BY relname`,
    );
    expect(rls.rows).toHaveLength(2);
    for (const row of rls.rows) {
      expect(row.relrowsecurity, row.relname).toBe(true);
      expect(row.relforcerowsecurity, row.relname).toBe(true);
    }

    const role = await db.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      `SELECT rolbypassrls, rolsuper FROM pg_roles
       WHERE rolname = 'stockroom_connector_step11'`,
    );
    expect(role.rows[0]).toMatchObject({ rolbypassrls: false, rolsuper: false });

    const privileges = await db.query<{
      can_select: boolean;
      can_insert: boolean;
      can_truncate: boolean;
    }>(
      `SELECT
         has_table_privilege('stockroom_connector_step11', 'policy_passages', 'SELECT') AS can_select,
         has_table_privilege('stockroom_connector_step11', 'policy_passages', 'INSERT') AS can_insert,
         has_table_privilege('stockroom_connector_step11', 'policy_passages', 'TRUNCATE') AS can_truncate`,
    );
    expect(privileges.rows[0]).toMatchObject({
      can_select: true,
      can_insert: true,
      can_truncate: false,
    });
  });

  it("finds products by the meaning of their description", async () => {
    const result = await asTenant(ORG_DEMO, (tx) =>
      findProductsByMeaning(
        tx,
        ORG_DEMO,
        "wireless barcode scanner for inventory",
        embedder,
      ),
    );

    expect(result.abstained).toBe(false);
    expect(result.products[0].productId).toBe("prod_scanner");
    expect(result.products[0].description).toContain("barcode");

    const unmatched = await asTenant(ORG_DEMO, (tx) =>
      findProductsByMeaning(
        tx,
        ORG_DEMO,
        "something for keeping vaccines cold",
        embedder,
      ),
    );
    expect(unmatched.abstained).toBe(true);
    expect(unmatched.products).toEqual([]);
  });

  it("replaces a document and its passages in one transaction", async () => {
    const first = await asTenant(ORG_DEMO, (tx) =>
      upsertPolicyDocument(
        tx,
        ORG_DEMO,
        {
          documentId: "warranty.md",
          title: "Warranty Policy",
          content: "1. Hardware carries a one-year warranty.",
        },
        embedder,
      ),
    );
    expect(first.passageCount).toBe(1);

    const second = await asTenant(ORG_DEMO, (tx) =>
      upsertPolicyDocument(
        tx,
        ORG_DEMO,
        {
          documentId: "warranty.md",
          title: "Warranty Policy",
          content:
            "1. Hardware carries a one-year warranty.\n2. Consumables are excluded.",
        },
        embedder,
      ),
    );
    expect(second.passageCount).toBe(2);

    const rows = await asTenant(ORG_DEMO, (tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM policy_passages
         WHERE document_id = 'warranty.md'`,
      ),
    );
    expect(rows.rows[0].n).toBe(2);
  });

  it("passes the fixed retrieval question set with the test embedder", async () => {
    const spec = JSON.parse(
      await readFile(resolve(process.cwd(), "evals/retrieval.json"), "utf8"),
    );
    const report = await runRetrievalEval(db, embedder, spec);

    expect(report.totalCases).toBe(12);
    expect(report.foundInTopThreeRate).toBeGreaterThanOrEqual(
      spec.minFoundInTopThreeRate,
    );
    expect(report.abstainAccuracy).toBeGreaterThanOrEqual(
      spec.minAbstainAccuracy,
    );
    expect(report.passed).toBe(true);
  });
});
