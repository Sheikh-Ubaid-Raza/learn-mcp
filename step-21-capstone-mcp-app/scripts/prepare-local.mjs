import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

if (path.basename(process.cwd()) !== "step-21-capstone-mcp-app") {
  throw new Error("Run inside step-21-capstone-mcp-app.");
}

const account = "b0426decb223714368d1564836ee0c76";
const profile = "second-account";

function randomSecret() {
  return randomBytes(48).toString("base64url");
}

function writePrivate(filename, content) {
  fs.writeFileSync(filename, content, { mode: 0o600 });
  try {
    fs.chmodSync(filename, 0o600);
  } catch {
    // Windows mode best effort
  }
}

if (!fs.existsSync(".env.neon")) {
  writePrivate(
    ".env.neon",
    `CLOUDFLARE_ACCOUNT_ID=${account}\nCF_AUTH_PROFILE=${profile}\n# Add Step 21 isolated Neon DATABASE_URL below:\n`,
  );
}

for (const envName of ["staging", "production"]) {
  const filename = `.secrets.${envName}`;
  if (!fs.existsSync(filename)) {
    writePrivate(
      filename,
      JSON.stringify({
        BETTER_AUTH_SECRET: randomSecret(),
        CONFIRMATION_SECRET: randomSecret(),
      }),
    );
  }
}

if (!fs.existsSync(".dev.vars")) {
  writePrivate(
    ".dev.vars",
    [
      `BETTER_AUTH_SECRET=${randomSecret()}`,
      `CONFIRMATION_SECRET=${randomSecret()}`,
      "BETTER_AUTH_URL=http://localhost:5173",
      `CLOUDFLARE_ACCOUNT_ID=${account}`,
      `CF_AUTH_PROFILE=${profile}`,
    ].join("\n") + "\n",
  );
}

console.log(
  "Prepared ignored Step 21 local secret files with fresh, per-environment secrets. No values displayed; no remote operations.",
);
