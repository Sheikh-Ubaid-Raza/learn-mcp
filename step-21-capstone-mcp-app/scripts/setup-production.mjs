import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const account = "b0426decb223714368d1564836ee0c76";
const profile = "second-account";

if (path.basename(process.cwd()) !== "step-21-capstone-mcp-app") {
  throw new Error("Run from step-21-capstone-mcp-app.");
}

const cf = path.resolve("node_modules/cf/bin/cf");
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run with npm run setup:prod.");

const argv = process.argv.slice(2);
const envIndex = argv.indexOf("--env");
const requestedEnv = envIndex === -1 ? "all" : (argv[envIndex + 1] ?? "");
if (!["all", "staging", "production"].includes(requestedEnv)) {
  throw new Error("Use --env staging, --env production or --env all.");
}
const targets = requestedEnv === "all" ? ["staging", "production"] : [requestedEnv];

function resourceNames(environment) {
  const prefix =
    environment === "staging" ? "learn-mcp-step-21-staging" : "learn-mcp-step-21";
  return {
    environment,
    worker: prefix,
    databaseName: `${prefix}-auth`,
    queues: [`${prefix}-inventory-imports`, `${prefix}-inventory-imports-dlq`],
    secretsFile: `.secrets.${environment}`,
  };
}

const hidden = [];
for (const file of [".dev.vars", ".env.neon", ".secrets.staging", ".secrets.production"]) {
  if (!fs.existsSync(file)) continue;
  const body = fs.readFileSync(file, "utf8");
  const values = file.startsWith(".secrets")
    ? Object.values(JSON.parse(body))
    : body
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => line.slice(line.indexOf("=") + 1).trim());
  for (let value of values) {
    if (typeof value !== "string") continue;
    value = value.replace(/^['"]|['"]$/g, "");
    if (value.length > 8) hidden.push(value);
    if (value.startsWith("postgres")) {
      const url = new URL(value);
      if (url.password) hidden.push(decodeURIComponent(url.password));
    }
  }
}

function redact(text) {
  let result = text;
  for (const value of hidden) result = result.replaceAll(value, "[REDACTED]");
  return result.replace(/postgres(?:ql)?:\/\/[^\s"']+/g, "[REDACTED_DATABASE_URL]");
}

const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: account, CF_AUTH_PROFILE: profile };
function run(file, args, display = false) {
  const result = spawnSync(process.execPath, [file, ...args], {
    encoding: "utf8",
    env,
    maxBuffer: 20 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (display || result.status !== 0) process.stdout.write(redact(output));
  if (result.status !== 0) {
    throw new Error(`Command failed: ${args[0] ?? file}. Stopped without deleting any resources.`);
  }
  return result.stdout;
}

function cloudflare(args, display = false) {
  return run(cf, [...args, "--profile", profile], display);
}
function json(args) {
  return JSON.parse(cloudflare(args));
}
function list(value) {
  if (Array.isArray(value)) return value;
  for (const key of ["result", "accounts", "databases", "queues"]) {
    if (Array.isArray(value?.[key])) return value[key];
  }
  throw new Error("Unrecognized Cloudflare list response. Stopped safely.");
}

function updateConfigD1(environment, databaseId) {
  const filename = "cloudflare.config.ts";
  const block = environment === "staging" ? "stagingResources" : "productionResources";
  const pattern = new RegExp(
    `(const ${block}: ResourceSet = \\{[\\s\\S]*?d1Id: )[^,\\n]+(,)`,
  );
  let text = fs.readFileSync(filename, "utf8");
  if (!pattern.test(text)) {
    throw new Error(`Could not locate ${block} d1Id in ${filename}.`);
  }
  const next = text.replace(pattern, `$1"${databaseId}"$2`);
  if (next !== text) fs.writeFileSync(filename, next);
}

try {
  for (const target of targets) {
    if (!fs.existsSync(resourceNames(target).secretsFile)) {
      throw new Error(`Missing ${resourceNames(target).secretsFile}; run npm run prepare:local first.`);
    }
  }

  const identity = json(["whoami"]);
  if (!identity.authenticated) {
    throw new Error("CLI is not authenticated. Stop and sign into the approved account.");
  }
  const accounts = list(json(["accounts", "list"]));
  if (!accounts.some((item) => item.id === account || item.account_id === account)) {
    throw new Error("Approved account is not available in this profile. Stop.");
  }
  console.log(`Verified profile ${profile}; pinned Cloudflare account ${account}.`);

  if (!argv.includes("--skip-checks")) {
    for (const script of ["typecheck", "test", "build"]) {
      run(npm, ["run", script], true);
    }
  }
  run(path.resolve("scripts/audit-git.mjs"), [], true);

  const databases = list(json(["d1", "list"]));
  const queues = list(json(["queues", "list"]));
  const provisioned = [];

  for (const target of targets) {
    const names = resourceNames(target);

    let database = databases.find((item) => item.name === names.databaseName);
    if (!database) {
      if (databases.length >= 10) {
        throw new Error("D1 free-plan limit (10/10) reached; no databases deleted.");
      }
      database = json(["d1", "create", "--name", names.databaseName]);
      database = database.result ?? database;
      databases.push(database);
    }
    const databaseId = database.uuid ?? database.id;
    if (!/^[\da-f-]{36}$/i.test(databaseId ?? "")) {
      throw new Error("Unexpected D1 ID response.");
    }

    for (const queueName of names.queues) {
      if (!queues.some((q) => (q.queue_name ?? q.name) === queueName)) {
        cloudflare(["queues", "create", "--queue-name", queueName]);
        queues.push({ queue_name: queueName });
      }
    }

    updateConfigD1(target, databaseId);

    // Apply D1 auth migrations locally and remotely
    cloudflare(["d1", "migrations", "apply", databaseId, "--dir", "migrations", "--local"], true);
    cloudflare(["d1", "migrations", "apply", databaseId, "--dir", "migrations"], true);

    cloudflare(["deploy", "--mode", target, "--secrets-file", names.secretsFile], true);
    run(path.resolve("scripts/verify-production.mjs"), ["--mode", target], true);
    provisioned.push(target);
  }

  console.log(`Provisioned and deployed: ${provisioned.join(", ")}.`);
} catch (err) {
  console.error(redact(err instanceof Error ? err.message : String(err)));
  process.exitCode = 1;
}
