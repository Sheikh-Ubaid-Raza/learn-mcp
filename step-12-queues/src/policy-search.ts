import { z } from "zod";
import type { QueryExecutor } from "./db";
import {
  embedText,
  embedTexts,
  formatPgVector,
  type EmbedderOptions,
} from "./embeddings";

export const DEFAULT_POLICY_THRESHOLD = 0.45;
// Measured with bge-m3 against the demo catalog: real product questions score
// 0.56-0.80, while an unmatched request ("something for keeping vaccines cold")
// tops out at 0.45, so 0.55 returns the right product and abstains otherwise.
export const DEFAULT_PRODUCT_THRESHOLD = 0.55;
export const MAX_POLICY_DOCUMENT_CHARS = 25_000;
export const MAX_POLICY_PASSAGES = 100;

export const SearchSalesPolicyInputSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, "Question must be at least 3 characters.")
    .max(500, "Question must be 500 characters or fewer.")
    .describe(
      "Natural-language question about sales discounts, returns, credit terms, or company rules.",
    ),
});

export const FindProductsInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "Search query must be at least 2 characters.")
    .max(300, "Search query must be 300 characters or fewer.")
    .describe(
      "Natural-language description of what the customer is looking for (e.g. 'wireless barcode reader' or 'something for sealing boxes').",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(5)
    .describe("Maximum number of matching products to return (1-10)."),
});

export const AddPolicyDocumentInputSchema = z.object({
  documentId: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/i,
      "documentId may only contain letters, numbers, dots, underscores, and hyphens.",
    )
    .describe("Document identifier, e.g. 'discounts.md' or 'returns.md'."),
  title: z
    .string()
    .trim()
    .min(2)
    .max(160)
    .describe("Human-readable title of the policy document."),
  content: z
    .string()
    .trim()
    .min(10, "Policy content is too short.")
    .describe(
      "Policy text with one numbered rule per line. Replaces any previous version of this document for your company.",
    ),
});

export interface PolicyPassageMatch {
  documentId: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
}

export interface SearchSalesPolicyResult {
  orgId: string;
  question: string;
  threshold: number;
  abstained: boolean;
  message: string;
  passages: PolicyPassageMatch[];
}

export interface ProductMatch {
  productId: string;
  name: string;
  categoryName: string;
  catalogPrice: string;
  description: string;
  similarity: number;
}

export interface FindProductsResult {
  orgId: string;
  query: string;
  threshold: number;
  abstained: boolean;
  message: string;
  products: ProductMatch[];
}

export interface ParsedPassage {
  line: number;
  content: string;
}

export class PolicyDocumentTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyDocumentTooLargeError";
  }
}

/**
 * Splits a policy document into one passage per non-empty rule line, preserving
 * the 1-based line number for exact citations. Skips markdown `#` headings.
 */
export function splitPolicyIntoPassages(content: string): ParsedPassage[] {
  if (content.length > MAX_POLICY_DOCUMENT_CHARS) {
    throw new PolicyDocumentTooLargeError(
      `Policy document exceeds the ${MAX_POLICY_DOCUMENT_CHARS.toLocaleString()} character limit (${content.length.toLocaleString()} characters). Split it into smaller documents.`,
    );
  }

  const lines = content.split(/\r?\n/);
  const passages: ParsedPassage[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    passages.push({
      line: i + 1,
      content: trimmed,
    });
  }

  if (passages.length === 0) {
    throw new Error("Policy document contains no rule lines to index.");
  }
  if (passages.length > MAX_POLICY_PASSAGES) {
    throw new PolicyDocumentTooLargeError(
      `Policy document has ${passages.length} rule lines, exceeding the maximum of ${MAX_POLICY_PASSAGES} passages per document.`,
    );
  }

  return passages;
}

/**
 * Searches the signed-in company's policy passages by cosine similarity.
 * Must be called inside `routeTenantDb` so `app.tenant_id` is set on the transaction.
 */
export async function searchSalesPolicy(
  db: QueryExecutor,
  orgId: string,
  question: string,
  embedder: EmbedderOptions,
  threshold: number = DEFAULT_POLICY_THRESHOLD,
): Promise<SearchSalesPolicyResult> {
  const vector = await embedText(question, embedder);
  const pgVector = formatPgVector(vector);

  const res = await db.query<{
    document_id: string;
    title: string;
    line: number;
    content: string;
    similarity: number;
  }>(
    `SELECT
       p.document_id,
       d.title,
       p.line,
       p.content,
       (1 - (p.embedding <=> $1::vector))::float8 AS similarity
     FROM policy_passages p
     JOIN policy_documents d
       ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $2
     ORDER BY p.embedding <=> $1::vector ASC
     LIMIT 3`,
    [pgVector, orgId],
  );

  const qualifying = res.rows
    .filter((row) => Number(row.similarity) >= threshold)
    .map((row) => ({
      documentId: row.document_id,
      title: row.title,
      line: Number(row.line),
      content: row.content,
      similarity: Number(Number(row.similarity).toFixed(4)),
    }));

  if (qualifying.length === 0) {
    return {
      orgId,
      question,
      threshold,
      abstained: true,
      message:
        "The company's sales policies do not cover this question. Tell the user plainly that it is not covered and they should check with their manager.",
      passages: [],
    };
  }

  return {
    orgId,
    question,
    threshold,
    abstained: false,
    message: `Found ${qualifying.length} matching policy passage(s). Cite the documentId and line number for every rule you use.`,
    passages: qualifying,
  };
}

/**
 * Searches the signed-in company's products by description meaning.
 * Must be called inside `routeTenantDb` so `app.tenant_id` is set on the transaction.
 */
export async function findProductsByMeaning(
  db: QueryExecutor,
  orgId: string,
  query: string,
  embedder: EmbedderOptions,
  limit: number = 5,
  threshold: number = DEFAULT_PRODUCT_THRESHOLD,
): Promise<FindProductsResult> {
  const vector = await embedText(query, embedder);
  const pgVector = formatPgVector(vector);

  const res = await db.query<{
    product_id: string;
    name: string;
    category_name: string;
    catalog_price: string;
    description: string;
    similarity: number;
  }>(
    `SELECT
       p.product_id,
       p.name,
       c.name AS category_name,
       p.catalog_price::text AS catalog_price,
       p.description,
       (1 - (p.description_embedding <=> $1::vector))::float8 AS similarity
     FROM products p
     JOIN categories c
       ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $2
       AND p.description_embedding IS NOT NULL
     ORDER BY p.description_embedding <=> $1::vector ASC
     LIMIT $3`,
    [pgVector, orgId, limit],
  );

  const qualifying = res.rows
    .filter((row) => Number(row.similarity) >= threshold)
    .map((row) => ({
      productId: row.product_id,
      name: row.name,
      categoryName: row.category_name,
      catalogPrice: row.catalog_price,
      description: row.description,
      similarity: Number(Number(row.similarity).toFixed(4)),
    }));

  if (qualifying.length === 0) {
    return {
      orgId,
      query,
      threshold,
      abstained: true,
      message:
        "No products in your company's catalog match that description closely enough. Tell the user plainly that no matching product was found.",
      products: [],
    };
  }

  return {
    orgId,
    query,
    threshold,
    abstained: false,
    message: `Found ${qualifying.length} matching product(s). Cite the productId and name for each product you recommend.`,
    products: qualifying,
  };
}

/**
 * Replaces a policy document and its rule passages in one tenant transaction.
 */
export async function upsertPolicyDocument(
  db: QueryExecutor,
  orgId: string,
  input: { documentId: string; title: string; content: string },
  embedder: EmbedderOptions,
): Promise<{
  orgId: string;
  documentId: string;
  title: string;
  passageCount: number;
}> {
  const passages = splitPolicyIntoPassages(input.content);
  const vectors = await embedTexts(
    passages.map((p) => p.content),
    embedder,
  );

  await db.query(
    `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (org_id, document_id)
     DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
    [orgId, input.documentId, input.title],
  );

  await db.query(
    `DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`,
    [orgId, input.documentId],
  );

  for (let i = 0; i < passages.length; i++) {
    const passage = passages[i];
    const pgVector = formatPgVector(vectors[i]);
    await db.query(
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, input.documentId, passage.line, passage.content, pgVector],
    );
  }

  return {
    orgId,
    documentId: input.documentId,
    title: input.title,
    passageCount: passages.length,
  };
}
