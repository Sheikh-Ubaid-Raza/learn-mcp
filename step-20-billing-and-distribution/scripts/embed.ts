import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runInTenantTransaction, withPgClient, type QueryExecutor } from "../src/db";
import {
  createWorkersAiRestEmbedder,
  embedTexts,
  formatPgVector,
  type EmbedderOptions,
} from "../src/embeddings";
import {
  BETA_WHOLESALE_ORG,
  DEFAULT_POLICY_BUNDLES,
  SAMPLE_PRODUCT_DESCRIPTIONS,
  STOCKROOM_DEMO_ORG,
  buildPrimaryPolicies,
  buildSecondaryPolicies,
  type SeedPolicyDoc,
} from "../src/policies-data";
import { upsertPolicyDocument } from "../src/policy-search";
import { seedOrgFromDemo } from "./seed";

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
      if (key && val) {
        vars.set(key, val);
      }
    }
  } catch {
    // Optional file
  }
  return vars;
}

/**
 * Falls back to the token `cf auth login` already stored on this machine, so the
 * learner does not have to create a second API token just to run `npm run embed`.
 * The token is read from disk and used only in this process; it is never logged.
 */
async function readCfLoginToken(profile: string): Promise<string | undefined> {
  if (!/^[a-zA-Z0-9_-]+$/.test(profile)) {
    throw new Error("CF_AUTH_PROFILE must contain only letters, digits, underscores or hyphens.");
  }
  const configHome =
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const candidates = [
    process.env.APPDATA
      ? join(process.env.APPDATA, "xdg.config/cloudflare/config", `${profile}.json`)
      : "",
    join(configHome, "cloudflare/config", `${profile}.json`),
  ].filter(Boolean);

  for (const file of candidates) {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as {
        oauth_token?: unknown;
      };
      if (typeof parsed.oauth_token === "string" && parsed.oauth_token) {
        return parsed.oauth_token;
      }
    } catch {
      // Try the next location.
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

  const devVars = await loadEnvFileMap(".dev.vars");
  const neonVars = await loadEnvFileMap(".env.neon");
  const getVar = (name: string): string | undefined =>
    process.env[name]?.trim() ||
    devVars.get(name)?.trim() ||
    neonVars.get(name)?.trim();

  // WORKERS_AI_API_TOKEN is the documented way. The cf login token is a local
  // convenience for the same account; both are never committed.
  const token = getVar("WORKERS_AI_API_TOKEN") ??
    (await readCfLoginToken(getVar("CF_AUTH_PROFILE") ?? "default"));
  const accountId = getVar("CLOUDFLARE_ACCOUNT_ID");

  if (!token || !accountId) {
    throw new Error(
      "Missing WORKERS_AI_API_TOKEN (or a cf login) or CLOUDFLARE_ACCOUNT_ID (put them in git-ignored .dev.vars or .env.neon, or pass USE_TEST_EMBEDDER=1 for offline testing).",
    );
  }

  return {
    mode: "workers-ai",
    ai: createWorkersAiRestEmbedder(accountId, token),
  };
}

export async function embedCompanyPoliciesAndProducts(
  db: QueryExecutor,
  orgId: string,
  documents: SeedPolicyDoc[],
  embedder: EmbedderOptions,
): Promise<{ docs: number; passages: number; products: number }> {
  return runInTenantTransaction(db, orgId, async (tx) => {
    let passages = 0;
    for (const doc of documents) {
      const res = await upsertPolicyDocument(tx, orgId, doc, embedder);
      passages += res.passageCount;
    }

    // Backfill sample product descriptions if missing, then embed all products.
    for (const [productId, desc] of Object.entries(SAMPLE_PRODUCT_DESCRIPTIONS)) {
      await tx.query(
        `UPDATE products
         SET description = COALESCE(description, $1)
         WHERE org_id = $2 AND product_id = $3`,
        [desc, orgId, productId],
      );
    }

    const prodRows = await tx.query<{
      product_id: string;
      name: string;
      description: string | null;
    }>(
      `SELECT product_id, name, description
       FROM products
       WHERE org_id = $1
       ORDER BY product_id`,
      [orgId],
    );

    const toEmbed = prodRows.rows.filter(
      (r) => (r.description && r.description.trim()) || r.name.trim(),
    );

    if (toEmbed.length > 0) {
      const texts = toEmbed.map(
        (r) => `${r.name}: ${r.description ?? r.name}`,
      );
      const vectors = await embedTexts(texts, embedder);
      for (let i = 0; i < toEmbed.length; i++) {
        await tx.query(
          `UPDATE products
           SET description_embedding = $1::vector
           WHERE org_id = $2 AND product_id = $3`,
          [formatPgVector(vectors[i]), orgId, toEmbed[i].product_id],
        );
      }
    }

    return {
      docs: documents.length,
      passages,
      products: toEmbed.length,
    };
  });
}

function parseOrgArgs(argv: string[]): string[] {
  const orgs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--org" && argv[i + 1]) {
      orgs.push(argv[i + 1].trim());
      i++;
    }
  }
  return orgs;
}

/**
 * Extra companies default to the standard policy set. Pass `--policy beta` to
 * give one the stricter set, so the same question asked by two companies gets
 * each company's own rule.
 */
function parsePolicyArg(argv: string[]): "demo" | "beta" {
  const index = argv.indexOf("--policy");
  const value = index === -1 ? "demo" : argv[index + 1];
  if (value !== "demo" && value !== "beta") {
    throw new Error(
      `Unknown --policy "${value ?? ""}". Use --policy demo (15% discount) or --policy beta (5% discount).`,
    );
  }
  return value;
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/embed.ts");

if (isMain) {
  const devVars = await loadEnvFileMap(".dev.vars");
  const databaseUrl =
    process.env.DATABASE_URL?.trim() || devVars.get("DATABASE_URL")?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is not set. Run via `npm run embed:prod` with .env.neon or set DATABASE_URL.",
    );
  }

  const embedder = await resolveEmbedderFromEnv();
  const extraOrgs = parseOrgArgs(process.argv.slice(2));
  const extraPolicy = parsePolicyArg(process.argv.slice(2));

  await withPgClient(databaseUrl, async (db) => {
    // Ensure org_beta_wholesale has sales/product rows before embedding.
    await seedOrgFromDemo(db, BETA_WHOLESALE_ORG);

    for (const bundle of DEFAULT_POLICY_BUNDLES) {
      const stats = await embedCompanyPoliciesAndProducts(
        db,
        bundle.orgId,
        bundle.documents,
        embedder,
      );
      console.log(
        `Embedded ${bundle.orgId}: ${stats.docs} docs, ${stats.passages} passages, ${stats.products} products.`,
      );
    }

    for (const orgId of extraOrgs) {
      if (orgId === STOCKROOM_DEMO_ORG || orgId === BETA_WHOLESALE_ORG) {
        continue;
      }
      await seedOrgFromDemo(db, orgId);
      const stats = await embedCompanyPoliciesAndProducts(
        db,
        orgId,
        extraPolicy === "beta" ? buildSecondaryPolicies() : buildPrimaryPolicies(),
        embedder,
      );
      console.log(
        `Embedded ${orgId} (${extraPolicy} policy set): ${stats.docs} docs, ${stats.passages} passages, ${stats.products} products.`,
      );
    }
  });
}
