import { z } from "zod";
import type { QueryExecutor } from "./db";
import {
  embedText,
  embedTexts,
  formatPgVector,
  type EmbedderOptions,
} from "./embeddings";

export const MAX_DOCUMENT_BYTES = 16_384;
export const MAX_PASSAGES_PER_DOCUMENT = 40;
export const DEFAULT_ABSTAIN_THRESHOLD = 0.35;

export class DocumentTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentTooLargeError";
  }
}

export const SearchSupplierTermsInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2)
    .max(300)
    .describe("Question about supplier terms, return policies, or catalog specifications."),
  docType: z
    .enum(["supplier_terms", "return_policy", "catalog_spec"])
    .optional()
    .describe("Optional filter for document type."),
  limit: z.number().int().min(1).max(8).default(4),
});

export const FindProductsByMeaningInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2)
    .max(200)
    .describe("Natural-language description of the product or category to find."),
  limit: z.number().int().min(1).max(15).default(5),
});

export const AddSupplierDocumentInputSchema = z.object({
  documentId: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, "documentId must be alphanumeric with hyphens or underscores."),
  supplierId: z.string().trim().max(80).optional(),
  title: z.string().trim().min(2).max(140),
  docType: z.enum(["supplier_terms", "return_policy", "catalog_spec"]),
  content: z
    .string()
    .min(10)
    .max(MAX_DOCUMENT_BYTES, `Document exceeds ${MAX_DOCUMENT_BYTES} character bound.`),
});

export interface CitedPassage {
  documentId: string;
  title: string;
  docType: string;
  lineStart: number;
  lineEnd: number;
  citation: string;
  similarity: number;
  passageText: string;
}

export interface SearchSupplierTermsResult {
  abstained: boolean;
  reason?: string;
  citations: CitedPassage[];
}

export interface ProductMeaningMatch {
  productId: string;
  sku: string;
  name: string;
  category: string;
  supplierName: string;
  onHand: number;
  available: number;
  unitCostCents: number;
  similarity: number;
}

export interface ChunkedPassage {
  lineStart: number;
  lineEnd: number;
  text: string;
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Splits a document into line-numbered passages so every search result can cite
 * an exact document title and line range (`title:Lstart-Lend`).
 */
export function chunkDocumentByLines(
  content: string,
  maxLinesPerChunk = 6,
): ChunkedPassage[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const chunks: ChunkedPassage[] = [];

  let currentLines: string[] = [];
  let startLine = 1;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const line = lines[idx] ?? "";
    const isBlank = line.trim().length === 0;

    if (isBlank && currentLines.length > 0) {
      chunks.push({
        lineStart: startLine,
        lineEnd: lineNum - 1,
        text: currentLines.join("\n").trim(),
      });
      currentLines = [];
      startLine = lineNum + 1;
      continue;
    }

    if (isBlank) {
      startLine = lineNum + 1;
      continue;
    }

    if (currentLines.length === 0) {
      startLine = lineNum;
    }
    currentLines.push(line);

    if (currentLines.length >= maxLinesPerChunk) {
      chunks.push({
        lineStart: startLine,
        lineEnd: lineNum,
        text: currentLines.join("\n").trim(),
      });
      currentLines = [];
      startLine = lineNum + 1;
    }
  }

  if (currentLines.length > 0) {
    chunks.push({
      lineStart: startLine,
      lineEnd: lines.length,
      text: currentLines.join("\n").trim(),
    });
  }

  return chunks.filter((c) => c.text.length > 0);
}

export async function searchSupplierTerms(
  db: QueryExecutor,
  input: z.infer<typeof SearchSupplierTermsInputSchema>,
  embedder: EmbedderOptions = {},
  abstainThreshold = DEFAULT_ABSTAIN_THRESHOLD,
): Promise<SearchSupplierTermsResult> {
  const queryVec = await embedText(input.query, embedder);
  const literal = formatPgVector(queryVec);

  const params: unknown[] = [literal, input.limit];
  const docTypeFilter = input.docType ? `AND d.doc_type = $3` : "";
  if (input.docType) {
    params.push(input.docType);
  }

  const res = await db.query<{
    document_id: string;
    title: string;
    doc_type: string;
    line_start: number;
    line_end: number;
    passage_text: string;
    similarity: number;
  }>(
    `SELECT
       d.id AS document_id,
       d.title,
       d.doc_type,
       p.line_start,
       p.line_end,
       p.passage_text,
       (1 - (p.embedding <=> $1::vector))::float8 AS similarity
     FROM document_passages p
     JOIN supplier_documents d ON d.id = p.document_id
     WHERE 1 = 1 ${docTypeFilter}
     ORDER BY p.embedding <=> $1::vector ASC
     LIMIT $2`,
    params,
  );

  const qualifying = res.rows.filter((r) => r.similarity >= abstainThreshold);
  if (qualifying.length === 0) {
    return {
      abstained: true,
      reason:
        "No supplier terms, return policy, or catalog specification in this company's documents matched closely enough to cite.",
      citations: [],
    };
  }

  return {
    abstained: false,
    citations: qualifying.map((r) => ({
      documentId: r.document_id,
      title: r.title,
      docType: r.doc_type,
      lineStart: r.line_start,
      lineEnd: r.line_end,
      citation: `${r.title} (L${r.line_start}-L${r.line_end})`,
      similarity: Number(r.similarity.toFixed(4)),
      passageText: r.passage_text,
    })),
  };
}

export async function findProductsByMeaning(
  db: QueryExecutor,
  input: z.infer<typeof FindProductsByMeaningInputSchema>,
  embedder: EmbedderOptions = {},
): Promise<ProductMeaningMatch[]> {
  const queryVec = await embedText(input.query, embedder);
  const literal = formatPgVector(queryVec);

  const res = await db.query<{
    product_id: string;
    sku: string;
    name: string;
    category: string;
    supplier_name: string;
    on_hand: number;
    available: number;
    unit_cost_cents: number;
    similarity: number;
  }>(
    `SELECT
       p.id AS product_id,
       p.sku,
       p.name,
       p.category,
       s.name AS supplier_name,
       p.on_hand,
       (p.on_hand - p.reserved)::int AS available,
       p.unit_cost_cents,
       (1 - (pe.embedding <=> $1::vector))::float8 AS similarity
     FROM product_embeddings pe
     JOIN products p ON p.id = pe.product_id
     JOIN suppliers s ON s.id = p.supplier_id
     ORDER BY pe.embedding <=> $1::vector ASC
     LIMIT $2`,
    [literal, input.limit],
  );

  return res.rows.map((r) => ({
    productId: r.product_id,
    sku: r.sku,
    name: r.name,
    category: r.category,
    supplierName: r.supplier_name,
    onHand: r.on_hand,
    available: r.available,
    unitCostCents: r.unit_cost_cents,
    similarity: Number(r.similarity.toFixed(4)),
  }));
}

export async function upsertSupplierDocument(
  db: QueryExecutor,
  orgId: string,
  input: z.infer<typeof AddSupplierDocumentInputSchema>,
  embedder: EmbedderOptions = {},
): Promise<{
  documentId: string;
  passageCount: number;
  embeddedCount: number;
  reusedCount: number;
}> {
  const byteLength = new TextEncoder().encode(input.content).byteLength;
  if (byteLength > MAX_DOCUMENT_BYTES) {
    throw new DocumentTooLargeError(
      `Document is ${byteLength} bytes, exceeding the ${MAX_DOCUMENT_BYTES}-byte limit.`,
    );
  }

  const chunks = chunkDocumentByLines(input.content);
  if (chunks.length > MAX_PASSAGES_PER_DOCUMENT) {
    throw new DocumentTooLargeError(
      `Document splits into ${chunks.length} passages, exceeding the ${MAX_PASSAGES_PER_DOCUMENT}-passage limit.`,
    );
  }

  const docHash = await sha256Hex(`${input.title}\n${input.docType}\n${input.content}`);

  // Reuse existing passage embeddings when content_hash is unchanged.
  const existingPassages = await db.query<{
    content_hash: string;
    embedding: string;
  }>(
    `SELECT content_hash, embedding::text AS embedding
     FROM document_passages
     WHERE document_id = $1`,
    [input.documentId],
  );
  const cachedByHash = new Map(
    existingPassages.rows.map((r) => [r.content_hash, r.embedding]),
  );

  const chunkHashes = await Promise.all(chunks.map((c) => sha256Hex(c.text)));
  const missingIndices: number[] = [];
  const missingTexts: string[] = [];

  for (let i = 0; i < chunks.length; i++) {
    if (!cachedByHash.has(chunkHashes[i]!)) {
      missingIndices.push(i);
      missingTexts.push(chunks[i]!.text);
    }
  }

  const newVectors =
    missingTexts.length > 0 ? await embedTexts(missingTexts, embedder) : [];

  const vectorLiterals = new Array<string>(chunks.length);
  for (let i = 0; i < chunks.length; i++) {
    const cached = cachedByHash.get(chunkHashes[i]!);
    if (cached) {
      vectorLiterals[i] = cached;
    }
  }
  for (let k = 0; k < missingIndices.length; k++) {
    const idx = missingIndices[k]!;
    vectorLiterals[idx] = formatPgVector(newVectors[k]!);
  }

  await db.query(
    `INSERT INTO supplier_documents (id, org_id, supplier_id, title, doc_type, content, content_hash, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (id) DO UPDATE
       SET supplier_id = EXCLUDED.supplier_id,
           title = EXCLUDED.title,
           doc_type = EXCLUDED.doc_type,
           content = EXCLUDED.content,
           content_hash = EXCLUDED.content_hash,
           updated_at = now()`,
    [
      input.documentId,
      orgId,
      input.supplierId ?? null,
      input.title,
      input.docType,
      input.content,
      docHash,
    ],
  );

  await db.query(`DELETE FROM document_passages WHERE document_id = $1`, [
    input.documentId,
  ]);

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    await db.query(
      `INSERT INTO document_passages (id, org_id, document_id, line_start, line_end, passage_text, content_hash, embedding)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector)`,
      [
        `${input.documentId}:p${i + 1}`,
        orgId,
        input.documentId,
        chunk.lineStart,
        chunk.lineEnd,
        chunk.text,
        chunkHashes[i]!,
        vectorLiterals[i]!,
      ],
    );
  }

  return {
    documentId: input.documentId,
    passageCount: chunks.length,
    embeddedCount: missingTexts.length,
    reusedCount: chunks.length - missingTexts.length,
  };
}
