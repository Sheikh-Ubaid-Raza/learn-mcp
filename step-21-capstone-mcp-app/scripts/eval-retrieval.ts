import { pathToFileURL } from "node:url";
import { runInTenantTransaction, withPgClient } from "../src/db";
import { searchSupplierTerms } from "../src/policy-search";
import { resolveEmbedderFromEnv } from "./embed";

export interface RetrievalCase {
  id: string;
  query: string;
  expectAbstain: boolean;
  expectedDocTitle?: string;
}

export const RETRIEVAL_CASES: RetrievalCase[] = [
  {
    id: "ret-1",
    query: "What is Apex Packaging's free freight threshold?",
    expectAbstain: false,
    expectedDocTitle: "Apex Packaging Supply Terms",
  },
  {
    id: "ret-2",
    query: "What is the restocking fee for opened barcode scanners?",
    expectAbstain: false,
    expectedDocTitle: "Beacon Hardware Return & Warranty Policy",
  },
  {
    id: "ret-3",
    query: "What is our company's employee dental insurance copay?",
    expectAbstain: true,
  },
];

async function main() {
  const args = process.argv.slice(2);
  const live = args.includes("--live");
  const orgIndex = args.indexOf("--org");
  const orgId = orgIndex !== -1 ? args[orgIndex + 1] : undefined;

  if (!live) {
    console.log(
      `Validated ${RETRIEVAL_CASES.length} retrieval evaluation cases (offline schema check, 0 API calls).`,
    );
    return;
  }

  if (!orgId || !process.env.DATABASE_URL) {
    throw new Error("Live retrieval eval requires --org <ORG_ID> and DATABASE_URL.");
  }

  const embedder = await resolveEmbedderFromEnv();
  let failures = 0;

  await withPgClient(process.env.DATABASE_URL, (db) =>
    runInTenantTransaction(db, orgId, async (tx) => {
      for (const c of RETRIEVAL_CASES) {
        const res = await searchSupplierTerms(tx, { query: c.query, limit: 3 }, embedder);
        if (c.expectAbstain) {
          if (!res.abstained) {
            console.error(`FAIL ${c.id}: expected abstention, got ${res.citations[0]?.citation}`);
            failures++;
          } else {
            console.log(`PASS ${c.id}: abstained as expected`);
          }
        } else {
          const hit = res.citations.find((x) => x.title === c.expectedDocTitle);
          if (res.abstained || !hit) {
            console.error(`FAIL ${c.id}: expected citation from "${c.expectedDocTitle}"`);
            failures++;
          } else {
            console.log(`PASS ${c.id}: cited ${hit.citation} (sim=${hit.similarity})`);
          }
        }
      }
    }),
  );

  if (failures > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
