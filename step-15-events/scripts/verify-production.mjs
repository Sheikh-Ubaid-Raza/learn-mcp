import fs from "node:fs";
const base = "https://learn-mcp-step-15.ubaid-stockroom.workers.dev";
const routes = [["/mcp", 401], ["/login", 200], ["/.well-known/oauth-protected-resource", 200],
  ["/.well-known/oauth-authorization-server/api/auth", 200]];
let verified = false;
for (let attempt = 1; attempt <= 7; attempt++) {
  let ok = true;
  console.log(`Read-only live verification ${attempt}/7`);
  for (const [route, expected] of routes) {
    try {
      const response = await fetch(base + route, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
      console.log(`${route}: HTTP ${response.status} (expected ${expected})`);
      if (response.status !== expected) {
        ok = false;
        console.log((await response.text()).slice(0, 180).replace(/\s+/g, " "));
      } else if (route === "/.well-known/oauth-protected-resource") {
        const metadata = await response.json();
        if (metadata.resource !== base + "/mcp" || !metadata.authorization_servers?.includes(base + "/api/auth")) {
          ok = false; console.log("Discovery points to an unexpected resource or issuer.");
        }
      } else if (route === "/.well-known/oauth-authorization-server/api/auth") {
        const metadata = await response.json();
        if (metadata.issuer !== base + "/api/auth") { ok = false; console.log("Issuer does not match this Worker."); }
      } else { await response.body?.cancel(); }
    } catch { ok = false; console.log(`${route}: request failed.`); }
  }
  if (ok) { verified = true; break; }
  if (attempt < 7) await new Promise((resolve) => setTimeout(resolve, 10_000));
}
if (!verified) {
  console.error("Live verification failed. No resources changed. Send these public route results to your coding agent.");
  process.exitCode = 1;
} else {
  const config = fs.readFileSync("cloudflare.config.ts", "utf8");
  const databaseId = /DB: bindings\.d1\(\{ id: "([^"]+)"/.exec(config)?.[1];
  const kvId = /SETTINGS_KV: bindings\.kv\(\{ id: "([^"]+)"/.exec(config)?.[1];
  let notes = fs.readFileSync("NOTES.md", "utf8");
  notes = notes.replace("MCP URL (deployment pending):", "Live MCP URL:")
    .replace("Deployment: pending terminal setup and verification.", "Deployment: completed in the learner's terminal on December 16, 2026; live MCP 401, login 200, OAuth resource discovery 200 and issuer metadata 200 verified. The first immediate check returned 404; the read-only follow-up passed.")
    .replace("Resource IDs: pending setup.", `Resource IDs: D1 ${databaseId}; KV ${kvId}. Deployment version e990579d-466b-4a83-b239-4014387fdd4b; startup 111 ms; uploaded gzip 1619.53 KiB.`);
  fs.writeFileSync("NOTES.md", notes);
  console.log(`Verified ${base}/mcp. NOTES.md updated. No data seeded and no resources changed.`);
}
