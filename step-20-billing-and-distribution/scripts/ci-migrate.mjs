import fs from "node:fs";
import { spawnSync } from "node:child_process";

// Applies additive D1 auth migrations to the selected environment before deploy.
// Reads the database ID from cloudflare.config.ts; no secret values are printed.
const argv = process.argv.slice(2);
const modeIndex = argv.indexOf("--mode");
const mode = modeIndex === -1 ? "production" : argv[modeIndex + 1];
if (mode !== "staging" && mode !== "production") {
  console.error("Use --mode staging or --mode production.");
  process.exit(1);
}
const text = fs.readFileSync("cloudflare.config.ts", "utf8");
const block = mode === "staging" ? "stagingResources" : "productionResources";
const match = new RegExp(`const ${block}: ResourceSet = \\{[\\s\\S]*?d1Id: "([^"]+)"`).exec(text);
if (!match || !/^[\da-f-]{36}$/i.test(match[1]) || /^0{8}-/.test(match[1])) {
  console.error(`No real D1 database ID is configured for ${mode}.`);
  process.exit(1);
}
const result = spawnSync(
  process.execPath,
  ["node_modules/cf/bin/cf", "d1", "migrations", "apply", match[1], "--dir", "migrations"],
  { stdio: "inherit", env: process.env },
);
if (result.status !== 0) {
  console.error(`D1 migration failed for ${mode}.`);
  process.exit(result.status ?? 1);
}
console.log(`Applied D1 migrations for ${mode}.`);
