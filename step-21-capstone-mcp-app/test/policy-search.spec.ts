import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embedInventoryOrg } from "../scripts/embed";
import { seedInventoryOrg } from "../scripts/seed";
import {
  DocumentTooLargeError,
  MAX_DOCUMENT_BYTES,
  findProductsByMeaning,
  searchSupplierTerms,
  upsertSupplierDocument,
} from "../src/policy-search";
import { createMigratedTestPg, type TestPgHandle } from "./pglite-helper";

let handle: TestPgHandle;
const ORG_A = "org_alpha_vec";

beforeAll(async () => {
  handle = await createMigratedTestPg();
  await seedInventoryOrg(handle.db, ORG_A, "primary");
  await embedInventoryOrg(handle.db, ORG_A, { mode: "test" });
});

afterAll(async () => {
  await handle.close();
});

describe("Extra 1: pgvector semantic search with citations and abstention", () => {
  it("cites exact document title and line numbers for matching supplier terms", async () => {
    const res = await handle.asTenant(ORG_A, (tx) =>
      searchSupplierTerms(
        tx,
        { query: "What is the restocking fee for opened returns?", limit: 3 },
        { mode: "test" },
        0.1,
      ),
    );
    expect(res.abstained).toBe(false);
    expect(res.citations.length).toBeGreaterThan(0);
    expect(res.citations[0]!.citation).toMatch(/\(L\d+-L\d+\)$/);
  });

  it("abstains when no passage meets the similarity threshold", async () => {
    const res = await handle.asTenant(ORG_A, (tx) =>
      searchSupplierTerms(
        tx,
        { query: "employee dental insurance copay schedule", limit: 3 },
        { mode: "test" },
        0.99,
      ),
    );
    expect(res.abstained).toBe(true);
    expect(res.citations).toEqual([]);
  });

  it("reuses unchanged passage embeddings by content_hash and enforces byte bounds", async () => {
    const first = await handle.asTenant(ORG_A, (tx) =>
      upsertSupplierDocument(
        tx,
        ORG_A,
        {
          documentId: "custom-terms-1",
          title: "Custom Freight Terms",
          docType: "supplier_terms",
          content: "Line 1: Net 30.\nLine 2: Free shipping over $500.",
        },
        { mode: "test" },
      ),
    );
    expect(first.embeddedCount).toBe(1);
    expect(first.reusedCount).toBe(0);

    const second = await handle.asTenant(ORG_A, (tx) =>
      upsertSupplierDocument(
        tx,
        ORG_A,
        {
          documentId: "custom-terms-1",
          title: "Custom Freight Terms",
          docType: "supplier_terms",
          content: "Line 1: Net 30.\nLine 2: Free shipping over $500.",
        },
        { mode: "test" },
      ),
    );
    expect(second.embeddedCount).toBe(0);
    expect(second.reusedCount).toBe(1);

    await expect(
      handle.asTenant(ORG_A, (tx) =>
        upsertSupplierDocument(
          tx,
          ORG_A,
          {
            documentId: "too-big",
            title: "Oversized Doc",
            docType: "catalog_spec",
            content: "x".repeat(MAX_DOCUMENT_BYTES + 10),
          },
          { mode: "test" },
        ),
      ),
    ).rejects.toThrow(DocumentTooLargeError);
  });

  it("finds products by natural-language meaning", async () => {
    const matches = await handle.asTenant(ORG_A, (tx) =>
      findProductsByMeaning(
        tx,
        { query: "waterproof shipping labels", limit: 3 },
        { mode: "test" },
      ),
    );
    expect(matches.length).toBeGreaterThan(0);
    expect(matches[0]!.sku).toBeTruthy();
  });
});
