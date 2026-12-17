import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) { console.error(result.stderr.trim()); throw new Error("Git audit blocked. Resolve the reported permission/ownership issue in your terminal."); }
  return result.stdout;
}
const localOnly = process.argv.includes("--local-only");
const root = localOnly ? path.resolve("..") : git(["rev-parse", "--show-toplevel"]).trim();
const step = path.join(root, "step-20-billing-and-distribution");
if (!localOnly) process.stdout.write(git(["-C", root, "status", "--short"]));
const privateFiles = [".dev.vars", ".env.neon", ".secrets", ".secrets.staging", ".secrets.production", ".cloudflare/stripe-test/setup.json", ".cloudflare/stripe-test/config.toml", "node_modules/", "src/widgets/generated.ts", "dist/"];
for (const file of localOnly ? [] : privateFiles) {
  const result = spawnSync("git", ["check-ignore", "--", "step-20-billing-and-distribution/" + file], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Not ignored: ${file}`);
  console.log(`Ignored: ${file}`);
}
const hidden = [];
for (const name of [".dev.vars", ".env.neon", ".secrets", ".secrets.staging", ".secrets.production"]) if (fs.existsSync(path.join(step, name))) {
  const body = fs.readFileSync(path.join(step, name), "utf8");
  const values = name.startsWith(".secrets") ? Object.values(JSON.parse(body)) : body.split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#")).map((line) => line.slice(line.indexOf("=") + 1).trim());
  for (const raw of values) if (typeof raw === "string" && raw.length > 15 && !/^(http:\/\/localhost|b0426|second-account)/.test(raw)) {
    const value = raw.replace(/^['"]|['"]$/g, ""); hidden.push(value);
    if (/^postgres/.test(value)) { const url = new URL(value); if (url.password) hidden.push(decodeURIComponent(url.password)); }
  }
}
const stripeSetup = path.join(step, ".cloudflare/stripe-test/setup.json");
const stripeCliConfig = path.join(step, ".cloudflare/stripe-test/config.toml");
if (fs.existsSync(stripeCliConfig)) {
  const config = fs.readFileSync(stripeCliConfig, "utf8");
  hidden.push(...(config.match(/(?:sk_test_|rk_test_|rkcs_test_)[A-Za-z0-9]+/g) ?? []).filter((value) => value.length > 15));
}
if (fs.existsSync(stripeSetup)) {
  try {
    const state = JSON.parse(fs.readFileSync(stripeSetup, "utf8"));
    for (const value of [state.secretKey, state.claimUrl, ...Object.values(state.webhooks ?? {}).map((item) => item.secret)]) {
      if (typeof value === "string" && value.length > 15) hidden.push(value);
    }
  } catch { throw new Error("Private Stripe setup cannot be parsed for credential auditing. Content withheld."); }
}
function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", ".cloudflare", ".wrangler", "dist", "coverage", ".git"].includes(entry.name) ||
      /^\.(env|dev\.vars|secrets)(?:$|\.)/.test(entry.name) && !entry.name.endsWith(".example") || entry.name === "generated.ts") return [];
    const absolute = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(absolute) : [path.relative(root, absolute).replaceAll("\\", "/")];
  });
}
const files = localOnly ? sourceFiles(step) : git(["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
let violations = 0;
for (const file of files) {
  const absolute = path.join(root, file);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) continue;
  const body = fs.readFileSync(absolute, "utf8");
  if (file.replaceAll("\\", "/").includes("/.cloudflare/stripe-test/")) { console.error(`Private Stripe file visible: ${file}`); violations++; }
  if (/^(?:\.secrets(?:\.|$)|\.dev\.vars(?:\.|$)|\.env(?:\.|$))/.test(path.basename(file)) && !file.endsWith(".example")) { console.error(`Private file visible: ${file}`); violations++; }
  if (hidden.some((value) => body.includes(value)) || /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(body)) {
    console.error(`Credential material detected in ${file}; content withheld.`); violations++;
  }
}
console.log(`Audited ${files.length} ${localOnly ? "candidate Step 20 source files (provisional; Git audit still required)" : "Git-visible files"}: ${violations} credential/private-file violations. No values printed.`);
if (violations) process.exitCode = 1;
