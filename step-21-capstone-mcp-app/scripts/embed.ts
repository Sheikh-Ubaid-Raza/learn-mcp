import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  runInTenantTransaction,
  withPgClient,
  type QueryExecutor,
} from "../src/db";
import {
  createWorkersAiRestEmbedder,
  embedTexts,
  formatPgVector,
  type EmbedderOptions,
} from "../src/embeddings";
import {
  sha256Hex,
  upsertSupplierDocument,
} from "../src/policy-search";

async function loadEnvFileMap(filename: string): Promise<Map<string, string>> {
  const vars = new Map<string, string>();
  try {
    const content = await readFile(resolve(process.cwd(), filename), "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      if (key && val) vars.set(key, val);
    }
  } catch {
    // Optional file
  }
  return vars;
}

async function readCfLoginToken(profile: string): Promise<string | undefined> {
  if (!/^[a-zA-Z0-9_-]+$/.test(profile)) {
    throw new Error("CF_AUTH_PROFILE must contain only letters, digits, underscores or hyphens.");
  }
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const candidates = [
    process.env.APPDATA
      ? join(process.env.APPDATA, "xdg.config/cloudflare/config", `${profile}.json`)
      : "",
    join(configHome, "cloudflare/config", `${profile}.json`),
  ].filter(Boolean);

  for (const file of candidates) {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as { oauth_token?: unknown };
      if (typeof parsed.oauth_token === "string" && parsed.oauth_token) {
        return parsed.oauth_token;
      }
    } catch {
      // Try next path
    }
  }
  return undefined;
}

export async function resolveEmbedderFromEnv(): Promise<EmbedderOptions> {
  if (
    process.env.USE_TEST_EMBEDDER === "1" ||
    process.env.EMBEDDER_MODE?.toLowerCase() === "test"
  ) {
    return { mode: "test" };
  }

  const neonEnv = await loadEnvFileMap(".env.neon");
  const devVars = await loadEnvFileMap(".dev.vars");
  const accountId =
    process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ||
    neonEnv.get("CLOUDFLARE_ACCOUNT_ID") ||
    devVars.get("CLOUDFLARE_ACCOUNT_ID");
  const profile =
    process.env.CF_AUTH_PROFILE?.trim() ||
    neonEnv.get("CF_AUTH_PROFILE") ||
    devVars.get("CF_AUTH_PROFILE") ||
    "second-account";
  const token =
    process.env.WORKERS_AI_API_TOKEN?.trim() ||
    neonEnv.get("WORKERS_AI_API_TOKEN") ||
    devVars.get("WORKERS_AI_API_TOKEN") ||
    (await readCfLoginToken(profile));

  if (accountId && token) {
    return {
      mode: "workers-ai",
      ai: createWorkersAiRestEmbedder(accountId, token),
    };
  }

  throw new Error(
    "Missing Workers AI credentials. Set CLOUDFLARE_ACCOUNT_ID + CF_AUTH_PROFILE/WORKERS_AI_API_TOKEN, or EMBEDDER_MODE=test for offline tests.",
  );
}

export const DEFAULT_STOCKROOM_DOCUMENTS = [
  {
    documentId: "apex-packaging-terms",
    title: "Apex Packaging Supply Terms",
    docType: "supplier_terms" as const,
    content: [
      "Apex Packaging Supply Standard Terms (2026)",
      "1. Payment terms: Net 30 from invoice date for approved accounts.",
      "2. Freight threshold: Orders of $400.00 or more qualify for free ground freight.",
      "3. Orders under $400.00 incur a flat $35.00 handling and shipping fee.",
      "",
      "4. Minimum order quantity: Corrugated boxes ship in bundles of 50; labels ship by the roll (minimum 10 rolls).",
      "5. Lead time: Standard dispatch is 4 business days from PO approval.",
    ].join("\n"),
  },
  {
    documentId: "beacon-return-policy",
    title: "Beacon Hardware Return & Warranty Policy",
    docType: "return_policy" as const,
    content: [
      "Beacon Hardware Co — Return & RMA Policy",
      "1. Unopened barcode scanners and label printers may be returned within 30 days with zero restocking fee.",
      "2. Opened or tested hardware requires an RMA number and is subject to a 15% inspection fee unless defective.",
      "",
      "3. Defective units under the 12-month warranty are replaced via advance shipment within 2 business days.",
    ].join("\n"),
  },
];

/**
 * Embeds sample supplier documents and all products for targetOrgId,
 * reusing unchanged embeddings via SHA-256 content_hash.
 */
export async function embedInventoryOrg(
  db: QueryExecutor,
  orgId: string,
  embedder: EmbedderOptions,
): Promise<{
  docsEmbedded: number;
  docsReused: number;
  productsEmbedded: number;
  productsReused: number;
}> {
  return runInTenantTransaction(db, orgId, async (tx) => {
    let docsEmbedded = 0;
    let docsReused = 0;

    for (const doc of DEFAULT_STOCKROOM_DOCUMENTS) {
      const res = await upsertSupplierDocument(
        tx,
        orgId,
        {
          documentId: `${orgId.slice(0, 14)}_${doc.documentId}`,
          title: doc.title,
          docType: doc.docType,
          content: doc.content,
        },
        embedder,
      );
      docsEmbedded += res.embeddedCount;
      docsReused += res.reusedCount;
    }

    const productsRes = await tx.query<{
      id: string;
      sku: string;
      name: string;
      category: string;
      supplier_name: string;
    }>(
      `SELECT p.id, p.sku, p.name, p.category, s.name AS supplier_name
       FROM products p
       JOIN suppliers s ON s.id = p.supplier_id
       ORDER BY p.sku ASC`,
    );

    const existingRes = await tx.query<{
      product_id: string;
      content_hash: string;
    }>(`SELECT product_id, content_hash FROM product_embeddings`);
    const existingHashes = new Map(
      existingRes.rows.map((r) => [r.product_id, r.content_hash]),
    );

    const toEmbed: Array<{ id: string; text: string; hash: string }> = [];
    let productsReused = 0;

    for (const p of productsRes.rows) {
      const text = `${p.sku} ${p.name} (${p.category}) supplied by ${p.supplier_name}`;
      const hash = await sha256Hex(text);
      if (existingHashes.get(p.id) === hash) {
        productsReused++;
      } else {
        toEmbed.push({ id: p.id, text, hash });
      }
    }

    if (toEmbed.length > 0) {
      const vectors = await embedTexts(
        toEmbed.map((x) => x.text),
        embedder,
      );
      for (let i = 0; i < toEmbed.length; i++) {
        const item = toEmbed[i]!;
        const literal = formatPgVector(vectors[i]!);
        await tx.query(
          `INSERT INTO product_embeddings (product_id, org_id, content_hash, embedding, updated_at)
           VALUES ($1, $2, $3, $4::vector, now())
           ON CONFLICT (product_id) DO UPDATE
             SET content_hash = EXCLUDED.content_hash,
                 embedding = EXCLUDED.embedding,
                 updated_at = now()`,
          [item.id, orgId, item.hash, literal],
        );
      }
    }

    return {
      docsEmbedded,
      docsReused,
      productsEmbedded: toEmbed.length,
      productsReused,
    };
  });
}

async function main() {
  const args = process.argv.slice(2);
  const orgIndex = args.indexOf("--org");
  const orgId = orgIndex !== -1 ? args[orgIndex + 1] : undefined;
  if (!orgId) {
    throw new Error("Usage: npm run embed:prod -- --org <ORGANIZATION_ID>");
  }

  const neonEnv = await loadEnvFileMap(".env.neon");
  const databaseUrl = process.env.DATABASE_URL?.trim() || neonEnv.get("DATABASE_URL");
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set.");
  }

  const embedder = await resolveEmbedderFromEnv();
  const counts = await withPgClient(databaseUrl, (db) =>
    embedInventoryOrg(db, orgId, embedder),
  );
  console.log(
    `Embedded ${orgId}: passages(new=${counts.docsEmbedded}, reused=${counts.docsReused}), products(new=${counts.productsEmbedded}, reused=${counts.productsReused}).`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
