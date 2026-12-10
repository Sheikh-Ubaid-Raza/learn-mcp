# Step 01: Hello World — Notes

**Live `/mcp` URL:** `https://learn-mcp-step-01.ubaidkamal62.workers.dev/mcp`

## Plan
1. Scaffold `step-01-hello-world/` with `package.json`, `wrangler.jsonc` (`name: "learn-mcp-step-01"`, `compatibility_date: "2026-12-10"` in UTC), `tsconfig.json` (`noEmit`, `moduleResolution: "bundler"`, `isolatedModules`, types `["./worker-configuration.d.ts", "node", "@cloudflare/vitest-plugin/types"]`), and `.dev.vars.example`.
2. Install pinned dependencies (`agents@0.35.1`, `@modelcontextprotocol/server@2.4.0` matching `agents`'s peer dependency, `zod@4.6.7`, `typescript@7.0.2`, `@cloudflare/vitest-plugin@1.11.1`, `vitest@5.1.2`, `wrangler@4.172.1`, `@types/node@26.6.11`).
3. Implement `src/index.ts` using `createMcpHandler` (once at module level) and a `createServer()` factory that builds a fresh `McpServer` per request, registering `greet` and `get_time` with Zod 4 `z.object(...)` schemas and `readOnlyHint: true`.
4. Add `vitest.config.ts` and `test/server.spec.ts` to test `tools/list`, 20 concurrent `greet` calls, `get_time` with a valid timezone, and `get_time` with an invalid timezone.
5. Run `npm run typecheck` and `npm test`, then deploy after confirmation and test in MCP Inspector, Claude, and ChatGPT.

## What I Did & How It Works
- **Scaffolded the Worker project:**
  - `package.json`: defines `dev`, `typecheck` (`wrangler types && tsc`), `test` (`vitest run`), and `deploy` scripts with pinned versions.
  - `wrangler.jsonc`: configures Worker `learn-mcp-step-01` with `compatibility_date: "2026-12-10"` (UTC; Node.js compatibility is on by default for dates from `2026-08-04`).
  - `tsconfig.json`: uses TypeScript 7 (`noEmit: true`) for type-checking while Wrangler bundles with esbuild.
  - `.dev.vars.example`: placeholder file (no secrets needed in Step 01).
- **Built the stateless remote MCP server (`src/index.ts`):**
  - `createMcpHandler` is created once at module level and routes `/mcp` requests.
  - On each request, it calls `createServer()`, which creates a fresh `McpServer` and registers `greet` (required `name` string) and `get_time` (optional IANA `timezone`, returning `isError: true` with a clear message if invalid). Nothing about a request is stored in module scope.
  - If `McpServer` were created once at module level instead of inside the factory, concurrent requests in the same Worker isolate would share one server instance and could mix up per-request context/state.
- **Verified with typecheck and Workers runtime tests (`test/server.spec.ts`):**
  - Initial test run returned `403` from `SELF.fetch("http://localhost/mcp")` because `createMcpHandler` enforces `Host` header validation (DNS rebinding protection) on localhost endpoints and Miniflare's `SELF.fetch` didn't set `Host` automatically. Adding `host: "localhost"` to the test's request headers fixed it without weakening server security.
  - `npm run typecheck` (`wrangler types && tsc`) passed with 0 errors.
  - `npm test` (`vitest run`) passed all 4 tests (including 20 concurrent `greet` calls).
- **Deployed to Cloudflare Workers:** registered `ubaidkamal62.workers.dev` and ran `npm run deploy` (`wrangler deploy`), publishing `https://learn-mcp-step-01.ubaidkamal62.workers.dev` (MCP endpoint at `/mcp`).

## Reflection
- **Learned:** Why `createMcpHandler` is created once at module level while `McpServer` is created inside a per-request factory—this keeps the server stateless under the 2026-07-28 MCP spec so concurrent requests in one Worker isolate never leak state.
- **Hard:** The first `npm test` run failed with `403` on every request because `createMcpHandler` checks the `Host` header for DNS rebinding protection; inspecting the installed `agents` handler showed why and setting `host: "localhost"` in the test's `SELF.fetch` headers resolved it.
- **Next on my own:** Deploy `learn-mcp-step-01` to Cloudflare Workers, verify `tools/list` and `tools/call` in the MCP Inspector, test `greet` and `get_time` in Claude and ChatGPT, and save `claude.png` and `chatgpt.png`.
