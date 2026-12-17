import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) {
    console.error(result.stderr.trim());
    throw new Error("Git audit blocked. Resolve the reported permission/ownership issue in your terminal.");
  }
  return result.stdout;
}

const localOnly = process.argv.includes("--local-only");
const root = localOnly ? path.resolve("..") : git(["rev-parse", "--show-toplevel"]).trim();
const step = path.join(root, "step-21-capstone-mcp-app");
if (!localOnly) process.stdout.write(git(["-C", root, "status", "--short"]));

const privateFiles = [
  ".dev.vars",
  ".env.neon",
  ".secrets",
  ".secrets.staging",
  ".secrets.production",
  ".cloudflare/d1-backups/",
  "node_modules/",
  "src/widgets/generated.ts",
  "dist/",
];

for (const file of localOnly ? [] : privateFiles) {
  const result = spawnSync("git", ["check-ignore", "--", "step-21-capstone-mcp-app/" + file], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`Not ignored: ${file}`);
  console.log(`Ignored: ${file}`);
}

const hidden = [];
for (const name of [".dev.vars", ".env.neon", ".secrets.staging", ".secrets.production"]) {
  const filePath = path.join(step, name);
  if (!fs.existsSync(filePath)) continue;
  const body = fs.readFileSync(filePath, "utf8");
  const values = name.startsWith(".secrets")
    ? Object.values(JSON.parse(body))
    : body
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => line.slice(line.indexOf("=") + 1).trim());
  for (const raw of values) {
    if (
      typeof raw === "string" &&
      raw.length > 15 &&
      !/^(http:\/\/localhost|b0426|second-account)/.test(raw)
    ) {
      const value = raw.replace(/^['"]|['"]$/g, "");
      hidden.push(value);
      if (/^postgres/.test(value)) {
        const url = new URL(value);
        if (url.password) hidden.push(decodeURIComponent(url.password));
      }
    }
  }
}

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (
      ["node_modules", ".cloudflare", ".wrangler", "dist", "coverage", ".git"].includes(entry.name) ||
      (/^\.(env|dev\.vars|secrets)(?:$|\.)/.test(entry.name) && !entry.name.endsWith(".example")) ||
      entry.name === "generated.ts"
    ) {
      return [];
    }
    const absolute = path.join(dir, entry.name);
    return entry.isDirectory()
      ? sourceFiles(absolute)
      : [path.relative(root, absolute).replaceAll("\\", "/")];
  });
}

const files = localOnly
  ? sourceFiles(step)
  : git(["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z"])
      .split("\0")
      .filter(Boolean);

let violations = 0;
for (const file of files) {
  const absolute = path.join(root, file);
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) continue;
  const body = fs.readFileSync(absolute, "utf8");
  if (/^(?:\.secrets(?:\.|$)|\.dev\.vars(?:\.|$)|\.env(?:\.|$))/.test(path.basename(file)) && !file.endsWith(".example")) {
    console.error(`Private file visible: ${file}`);
    violations++;
  }
  if (
    hidden.some((value) => body.includes(value)) ||
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(body)
  ) {
    console.error(`Credential material detected in ${file}; content withheld.`);
    violations++;
  }
}

console.log(
  `Audited ${files.length} ${
    localOnly ? "candidate Step 21 source files (provisional; Git audit still required)" : "Git-visible files"
  }: ${violations} credential/private-file violations. No values printed.`,
);
if (violations) process.exitCode = 1;
