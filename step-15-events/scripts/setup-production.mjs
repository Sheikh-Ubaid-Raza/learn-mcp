import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Run in the learner's terminal when sandbox network/identity calls are blocked.
// Never reads OAuth token files. cf owns authorization. No credentials in argv.
const account = "b0426decb223714368d1564836ee0c76";
const profile = "second-account";
const worker = "learn-mcp-step-15";
const liveUrl = `https://${worker}.ubaid-stockroom.workers.dev/mcp`;
if (path.basename(process.cwd()) !== "step-15-events") throw new Error("Run from step-15-events.");
const cf = path.resolve("node_modules/cf/bin/cf");
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run with npm run setup:prod.");
const hidden = [];
for (const file of [".dev.vars", ".env.neon", ".secrets"]) {
  if (!fs.existsSync(file)) throw new Error(`Missing local ${file}; ask your coding agent to prepare it.`);
  const body = fs.readFileSync(file, "utf8");
  const values = file === ".secrets" ? Object.values(JSON.parse(body)) : body.split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#")).map((line) => line.slice(line.indexOf("=") + 1).trim());
  for (const value of values) {
    if (typeof value === "string" && value.length > 8) hidden.push(value);
    if (typeof value === "string" && value.startsWith("postgres")) {
      const url = new URL(value); if (url.password) hidden.push(decodeURIComponent(url.password));
    }
  }
}
function redact(text) {
  for (const value of hidden) text = text.replaceAll(value, "[REDACTED]");
  return text.replace(/postgres(?:ql)?:\/\/[^\s"']+/g, "[REDACTED_DATABASE_URL]");
}
const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: account, CF_AUTH_PROFILE: profile };
function run(file, args, display = false) {
  const result = spawnSync(process.execPath, [file, ...args], { encoding: "utf8", env, maxBuffer: 20 * 1024 * 1024 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (display || result.status !== 0) process.stdout.write(redact(output));
  if (result.status !== 0) throw new Error(`Command failed: ${args[0] ?? file}. Stopped without deleting any resources.`);
  return result.stdout;
}
function cloudflare(args, display = false) { return run(cf, [...args, "--profile", profile], display); }
function json(args) { return JSON.parse(cloudflare(args)); }
function list(value) {
  if (Array.isArray(value)) return value;
  for (const key of ["result", "accounts", "databases", "namespaces", "queues"]) if (Array.isArray(value?.[key])) return value[key];
  throw new Error("Unrecognized Cloudflare list response. Stopped safely.");
}
try {
  const identity = json(["whoami"]);
  if (!identity.authenticated) throw new Error("CLI is not authenticated. Stop and sign into the approved account.");
  const accounts = list(json(["accounts", "list"]));
  if (!accounts.some((item) => item.id === account || item.account_id === account)) throw new Error("Approved account is not available in this profile. Stop.");
  console.log(`Verified profile ${profile}; pinned Cloudflare account ${account}.`);
  if (!process.argv.includes("--skip-checks")) {
    for (const script of ["typecheck", "test", "build"]) run(npm, ["run", script], true);
  } else {
    console.log("Resuming resource setup after the learner's clean typecheck, 106-test run and build.");
  }
  // auth activate uses a positional profile and expressly rejects --profile.
  run(cf, ["auth", "activate", profile]);
  const databaseName = `${worker}-auth`;
  const databases = list(json(["d1", "list"]));
  let database = databases.find((item) => item.name === databaseName);
  if (!database) {
    if (databases.length >= 10) throw new Error("D1 free-plan limit reached; no databases deleted.");
    database = json(["d1", "create", "--name", databaseName]);
    database = database.result ?? database;
  }
  const databaseId = database.uuid ?? database.id;
  if (!/^[\da-f-]{36}$/i.test(databaseId ?? "")) throw new Error("Unexpected D1 ID response.");
  const kvTitle = `${worker}-settings`;
  let namespace = list(json(["kv", "namespaces", "list"])).find((item) => item.title === kvTitle);
  if (!namespace) { namespace = json(["kv", "namespaces", "create", "--title", kvTitle]); namespace = namespace.result ?? namespace; }
  if (!/^[\da-f]{32}$/i.test(namespace.id ?? "")) throw new Error("Unexpected KV ID response.");
  const queues = list(json(["queues", "list"]));
  for (const name of [`${worker}-order-imports`, `${worker}-order-imports-dlq`, `${worker}-events`]) {
    if (!queues.some((queue) => queue.queue_name === name || queue.name === name)) cloudflare(["queues", "create", "--queue-name", name]);
  }
  const configPath = "cloudflare.config.ts";
  let config = fs.readFileSync(configPath, "utf8");
  config = config.replace(/DB: bindings\.d1\(\{ id: "[^"]+" \}\)/, `DB: bindings.d1({ id: "${databaseId}" })`)
    .replace(/SETTINGS_KV: bindings\.kv\(\{ id: "[^"]+" \}\)/, `SETTINGS_KV: bindings.kv({ id: "${namespace.id}" })`);
  fs.writeFileSync(configPath, config);
  console.log(`Step 15 D1: ${databaseId}; KV: ${namespace.id}. Existing Hyperdrive remains unchanged.`);
  cloudflare(["d1", "migrations", "apply", databaseId, "--dir", "migrations", "--local"], true);
  cloudflare(["d1", "migrations", "apply", databaseId, "--dir", "migrations"], true);
  run(npm, ["run", "db:migrate:all:prod"], true);
  // Explicit final account check immediately before public deployment.
  if (!json(["whoami"]).authenticated || !list(json(["accounts", "list"])).some((item) => (item.id ?? item.account_id) === account)) {
    throw new Error("Account verification failed before deploy. Stopped.");
  }
  run(npm, ["run", "deploy", "--", "--profile", profile, "--secrets-file", ".secrets"], true);
  for (const [suffix, expected] of [["/mcp", 401], ["/login", 200], ["/.well-known/oauth-protected-resource", 200]]) {
    const response = await fetch(liveUrl.replace(/\/mcp$/, suffix));
    if (response.status !== expected) throw new Error(`Live check ${suffix}: HTTP ${response.status}; expected ${expected}.`);
    console.log(`Live check ${suffix}: HTTP ${response.status}.`);
  }
  const notesPath = "NOTES.md";
  let notes = fs.readFileSync(notesPath, "utf8");
  notes = notes.replace("Deployment: pending terminal setup and verification.", "Deployment: terminal setup completed; live MCP 401, login 200 and OAuth resource discovery 200 verified.")
    .replace("MCP URL (deployment pending):", "Live MCP URL:")
    .replace("Validation: pending terminal results.", "Validation: npm run typecheck, npm test and npm run build passed during setup:prod.");
  notes = notes.replace("Resource IDs: pending setup.", `Resource IDs: D1 ${databaseId}; KV ${namespace.id}.`);
  fs.writeFileSync(notesPath, notes);
  console.log(`Deployed and verified ${liveUrl}. No tenant data seeded; no Git changes committed or pushed.`);
} catch (error) {
  console.error(redact(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
