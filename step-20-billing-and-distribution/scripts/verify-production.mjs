const argv = process.argv.slice(2);
const modeIndex = argv.indexOf("--mode");
const mode = modeIndex === -1 ? "production" : argv[modeIndex + 1];
const bases = {
  staging: "https://learn-mcp-step-20-staging.ubaid-stockroom.workers.dev",
  production: "https://learn-mcp-step-20.ubaid-stockroom.workers.dev",
};
const configuredBase = mode === "staging"
  ? process.env.STOCKROOM_STAGING_DOMAIN
  : process.env.STOCKROOM_PRODUCTION_DOMAIN;
const base = configuredBase ? `https://${configuredBase}` : bases[mode];
if (!base) {
  console.error("Use --mode staging or --mode production.");
  process.exit(1);
}
const routes = [
  ["/mcp", 401],
  ["/login", 200],
  ["/billing/webhook", 405],
  ["/.well-known/oauth-protected-resource", 200],
  ["/.well-known/oauth-authorization-server/api/auth", 200],
];
let verified = false;
for (let attempt = 1; attempt <= 7; attempt++) {
  let ok = true;
  console.log(`[${mode}] Read-only live verification ${attempt}/7 for ${base}`);
  for (const [route, expected] of routes) {
    try {
      const response = await fetch(base + route, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
      console.log(`${route}: HTTP ${response.status} (expected ${expected})`);
      if (response.status !== expected) {
        ok = false;
        await response.body?.cancel();
      } else if (route === "/.well-known/oauth-protected-resource") {
        const metadata = await response.json();
        if (metadata.resource !== base + "/mcp" || !metadata.authorization_servers?.includes(base + "/api/auth")) {
          ok = false;
          console.log("Discovery points to an unexpected resource or issuer.");
        }
        if (!["stockroom:read", "stockroom:write", "stockroom:admin"].every((scope) => metadata.scopes_supported?.includes(scope))) {
          ok = false;
          console.log("Protected resource metadata is missing a Stockroom scope.");
        }
      } else if (route === "/.well-known/oauth-authorization-server/api/auth") {
        const metadata = await response.json();
        if (metadata.issuer !== base + "/api/auth") {
          ok = false;
          console.log("Issuer does not match this Worker.");
        }
      } else {
        await response.body?.cancel();
      }
    } catch {
      ok = false;
      console.log(`${route}: request failed.`);
    }
  }
  if (ok) {
    verified = true;
    break;
  }
  if (attempt < 7) await new Promise((resolve) => setTimeout(resolve, 10_000));
}
if (!verified) {
  console.error(`[${mode}] Live verification failed. No resources changed.`);
  process.exitCode = 1;
} else {
  console.log(`[${mode}] Verified ${base}/mcp. No data seeded and no resources changed.`);
}
