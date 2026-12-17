import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { withPgClient } from "../src/db";
import { runMigrations } from "./migrate";

async function loadDevVarsMap(): Promise<Map<string, string>> {
  const vars = new Map<string, string>();
  try {
    const devVars = await readFile(resolve(process.cwd(), ".dev.vars"), "utf8");
    for (const rawLine of devVars.split(/\r?\n/)) {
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
    // .dev.vars is optional when env vars are passed directly
  }
  return vars;
}

export async function collectTenantDatabaseUrls(): Promise<
  Array<{ label: string; url: string }>
> {
  const fileVars = await loadDevVarsMap();
  const getVar = (name: string): string | undefined =>
    process.env[name]?.trim() || fileVars.get(name)?.trim();

  const candidates: Array<{ label: string; url: string }> = [];
  const sharedUrl = getVar("DATABASE_URL");
  if (sharedUrl) {
    candidates.push({ label: "shared (DATABASE_URL)", url: sharedUrl });
  }

  const enterpriseUrl = getVar("ENTERPRISE_DATABASE_URL");
  if (enterpriseUrl && !enterpriseUrl.includes("ep-enterprise.region.aws.neon.tech")) {
    candidates.push({
      label: "enterprise (ENTERPRISE_DATABASE_URL)",
      url: enterpriseUrl,
    });
  }

  const extra = getVar("TENANT_DATABASE_URLS");
  if (extra) {
    extra
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean)
      .forEach((url, index) => {
        candidates.push({ label: `extra[${index}]`, url });
      });
  }

  const seen = new Set<string>();
  const unique: Array<{ label: string; url: string }> = [];
  for (const item of candidates) {
    if (!seen.has(item.url)) {
      seen.add(item.url);
      unique.push(item);
    }
  }

  if (unique.length === 0) {
    throw new Error(
      "No tenant database URLs found. Set DATABASE_URL (and optionally ENTERPRISE_DATABASE_URL) in .dev.vars or .env.neon.",
    );
  }

  return unique;
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/migrate-all.ts");

if (isMain) {
  const targets = await collectTenantDatabaseUrls();
  for (const target of targets) {
    const applied = await withPgClient(target.url, (db) => runMigrations(db));
    if (applied.length === 0) {
      console.log(`[${target.label}] All migrations are already applied.`);
    } else {
      console.log(
        `[${target.label}] Applied ${applied.length} migration(s): ${applied.join(", ")}`,
      );
    }
  }
}
