import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

if (path.basename(process.cwd()) !== "step-17-testing-and-observability") throw new Error("Run inside Step 17.");
// Read only explicitly permitted reusable credentials; never copy an environment file.
const source = path.resolve("../step-16-security-hardening/.env.neon");
const values = new Map();
if (fs.existsSync(source)) for (const line of fs.readFileSync(source, "utf8").split(/\r?\n/)) {
  const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
  if (match && ["DATABASE_URL", "ENTERPRISE_DATABASE_URL", "WORKERS_AI_API_TOKEN", "TENANT_DATABASE_URLS"].includes(match[1])) values.set(match[1], match[2]);
}
const account = "b0426decb223714368d1564836ee0c76";
const profile = "second-account";
if (!fs.existsSync(".env.neon")) {
  const lines = [`CLOUDFLARE_ACCOUNT_ID=${account}`, `CF_AUTH_PROFILE=${profile}`];
  for (const [name, value] of values) lines.push(`${name}=${value}`);
  fs.writeFileSync(".env.neon", lines.join("\n") + "\n", { mode: 0o600 });
}
if (!fs.existsSync(".secrets")) {
  const secrets = { BETTER_AUTH_SECRET: randomBytes(48).toString("base64url"), CONFIRMATION_SECRET: randomBytes(48).toString("base64url") };
  fs.writeFileSync(".secrets", JSON.stringify(secrets), { mode: 0o600 });
}
if (!fs.existsSync(".dev.vars")) {
  const secrets = JSON.parse(fs.readFileSync(".secrets", "utf8"));
  fs.writeFileSync(".dev.vars", Object.entries({ ...secrets, BETTER_AUTH_URL: "http://localhost:5173", CLOUDFLARE_ACCOUNT_ID: account,
    CF_AUTH_PROFILE: profile }).map(([name, value]) => `${name}=${value}`).join("\n") + "\n", { mode: 0o600 });
}
console.log("Prepared ignored Step 17 local files with fresh auth/confirmation keys. No values displayed; no remote operations.");
console.log(values.has("DATABASE_URL") ? "Reusable owner database credential available." : "Owner database credential unavailable; provisioning must stop before migrations.");
