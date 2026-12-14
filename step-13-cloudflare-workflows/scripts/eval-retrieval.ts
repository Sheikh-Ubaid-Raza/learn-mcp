import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import {
  runInTenantTransaction,
  withPgClient,
  type QueryExecutor,
  type QueryResultRow,
} from "../src/db";
import type { EmbedderOptions } from "../src/embeddings";
import {
  BETA_WHOLESALE_ORG,
  DEFAULT_POLICY_BUNDLES,
} from "../src/policies-data";
import { searchSalesPolicy } from "../src/policy-search";
import { embedCompanyPoliciesAndProducts, resolveEmbedderFromEnv } from "./embed";
import { runMigrations } from "./migrate";
import { seedOrgFromDemo } from "./seed";

interface CiteExpected {
  type: "cite";
  documentId: string;
  line: number;
}

interface AbstainExpected {
  type: "abstain";
}

interface RetrievalCase {
  id: string;
  orgId: string;
  question: string;
  expected: CiteExpected | AbstainExpected;
}

interface RetrievalEvalSpec {
  threshold: number;
  minFoundInTopThreeRate: number;
  minAbstainAccuracy: number;
  cases: RetrievalCase[];
}

export interface RetrievalEvalReport {
  mode: "test" | "live";
  threshold: number;
  totalCases: number;
  citeCases: number;
  citeHits: number;
  foundInTopThreeRate: number;
  abstainCases: number;
  abstainHits: number;
  abstainAccuracy: number;
  passed: boolean;
  details: Array<{
    id: string;
    orgId: string;
    passed: boolean;
    abstained: boolean;
    topMatch?: string;
    topSimilarity?: number;
  }>;
}

export async function runRetrievalEval(
  db: QueryExecutor,
  embedder: EmbedderOptions,
  spec: RetrievalEvalSpec,
): Promise<RetrievalEvalReport> {
  let citeCases = 0;
  let citeHits = 0;
  let abstainCases = 0;
  let abstainHits = 0;

  const details: RetrievalEvalReport["details"] = [];

  for (const testCase of spec.cases) {
    const result = await runInTenantTransaction(db, testCase.orgId, (tx) =>
      searchSalesPolicy(
        tx,
        testCase.orgId,
        testCase.question,
        embedder,
        spec.threshold,
      ),
    );

    const top = result.passages[0];
    let casePassed = false;

    if (testCase.expected.type === "cite") {
      citeCases++;
      const expectedDoc = testCase.expected.documentId;
      const expectedLine = testCase.expected.line;
      const hit =
        !result.abstained &&
        result.passages.some(
          (p) => p.documentId === expectedDoc && p.line === expectedLine,
        );
      if (hit) {
        citeHits++;
      }
      casePassed = hit;
    } else {
      abstainCases++;
      const hit = result.abstained && result.passages.length === 0;
      if (hit) {
        abstainHits++;
      }
      casePassed = hit;
    }

    details.push({
      id: testCase.id,
      orgId: testCase.orgId,
      passed: casePassed,
      abstained: result.abstained,
      topMatch: top ? `${top.documentId}:${top.line}` : undefined,
      topSimilarity: top?.similarity,
    });
  }

  const foundInTopThreeRate = citeCases === 0 ? 1 : citeHits / citeCases;
  const abstainAccuracy = abstainCases === 0 ? 1 : abstainHits / abstainCases;
  const passed =
    foundInTopThreeRate >= spec.minFoundInTopThreeRate &&
    abstainAccuracy >= spec.minAbstainAccuracy;

  return {
    mode: embedder.mode === "test" ? "test" : "live",
    threshold: spec.threshold,
    totalCases: spec.cases.length,
    citeCases,
    citeHits,
    foundInTopThreeRate,
    abstainCases,
    abstainHits,
    abstainAccuracy,
    passed,
    details,
  };
}

function createPgliteExecutor(pg: PGlite): QueryExecutor {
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

const isMain =
  typeof process !== "undefined" &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/eval-retrieval.ts");

if (isMain) {
  const specRaw = await readFile(
    resolve(process.cwd(), "evals/retrieval.json"),
    "utf8",
  );
  const spec = JSON.parse(specRaw) as RetrievalEvalSpec;
  const liveMode = process.argv.includes("--live");

  let report: RetrievalEvalReport;

  if (liveMode) {
    const databaseUrl = process.env.DATABASE_URL?.trim();
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required with --live.");
    }
    const embedder = await resolveEmbedderFromEnv();
    report = await withPgClient(databaseUrl, (db) =>
      runRetrievalEval(db, embedder, spec),
    );
  } else {
    const pg = new PGlite({ extensions: { vector } });
    const db = createPgliteExecutor(pg);
    try {
      await runMigrations(db);
      await seedOrgFromDemo(db, BETA_WHOLESALE_ORG);
      const embedder: EmbedderOptions = { mode: "test" };
      for (const bundle of DEFAULT_POLICY_BUNDLES) {
        await embedCompanyPoliciesAndProducts(
          db,
          bundle.orgId,
          bundle.documents,
          embedder,
        );
      }
      report = await runRetrievalEval(db, embedder, spec);
    } finally {
      await pg.close();
    }
  }

  console.log(
    `Retrieval Eval (${report.mode}, threshold=${report.threshold}):`,
  );
  for (const d of report.details) {
    const status = d.passed ? "PASS" : "FAIL";
    const info = d.abstained
      ? "abstained"
      : `${d.topMatch ?? "none"} (sim=${d.topSimilarity ?? 0})`;
    console.log(`  [${status}] ${d.id} (${d.orgId}) -> ${info}`);
  }
  console.log(
    `Found in top 3: ${report.citeHits}/${report.citeCases} (${(report.foundInTopThreeRate * 100).toFixed(1)}%)`,
  );
  console.log(
    `Abstain accuracy: ${report.abstainHits}/${report.abstainCases} (${(report.abstainAccuracy * 100).toFixed(1)}%)`,
  );

  if (!report.passed) {
    console.error("Retrieval evaluation failed minimum thresholds.");
    process.exit(1);
  }
}
