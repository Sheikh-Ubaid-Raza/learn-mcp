import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

if (path.basename(process.cwd()) !== "step-20-billing-and-distribution") throw new Error("Run inside Step 20.");

// Read only explicitly permitted reusable credentials from the previous step.
// Values are copied into git-ignored local files and never printed.
const source = path.resolve("../step-17-testing-and-observability/.env.neon");
const values = new Map();
if (fs.existsSync(source)) {
  for (const line of fs.readFileSync(source, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match && ["DATABASE_URL", "ENTERPRISE_DATABASE_URL", "WORKERS_AI_API_TOKEN", "TENANT_DATABASE_URLS"].includes(match[1])) {
      if (match[2].trim()) values.set(match[1], match[2]);
    }
  }
}

const account = "b0426decb223714368d1564836ee0c76";
const profile = "second-account";

function randomSecret() {
  return randomBytes(48).toString("base64url");
}

function writePrivate(filename, content) {
  fs.writeFileSync(filename, content, { mode: 0o600 });
  try { fs.chmodSync(filename, 0o600); } catch { /* Windows mode best effort */ }
}

if (!fs.existsSync(".env.neon")) {
  const lines = [`CLOUDFLARE_ACCOUNT_ID=${account}`, `CF_AUTH_PROFILE=${profile}`];
  for (const [name, value] of values) lines.push(`${name}=${value}`);
  writePrivate(".env.neon", lines.join("\n") + "\n");
}

for (const envName of ["staging", "production"]) {
  const filename = `.secrets.${envName}`;
  if (!fs.existsSync(filename)) {
    writePrivate(filename, JSON.stringify({
      BETTER_AUTH_SECRET: randomSecret(),
      CONFIRMATION_SECRET: randomSecret(),
    }));
  }
}

if (!fs.existsSync(".dev.vars")) {
  writePrivate(".dev.vars", [
    `BETTER_AUTH_SECRET=${randomSecret()}`,
    `CONFIRMATION_SECRET=${randomSecret()}`,
    "BETTER_AUTH_URL=http://localhost:5173",
    `CLOUDFLARE_ACCOUNT_ID=${account}`,
    `CF_AUTH_PROFILE=${profile}`,
  ].join("\n") + "\n");
}

console.log("Prepared ignored Step 20 local files with fresh, per-environment secrets. No values displayed; no remote operations.");
console.log(values.has("DATABASE_URL") ? "Reusable owner database credential available for seeding/embedding." : "Owner database credential unavailable; provisioning must stop before migrations/deploy if needed.");
