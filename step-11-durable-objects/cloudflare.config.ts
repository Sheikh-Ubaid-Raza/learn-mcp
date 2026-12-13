import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 11 keeps step 10's multi-tenant sales server, pgvector search, Generative
 * UI and Skills over MCP, and adds per-user state in a Durable Object:
 * - D1 holds Better Auth data and the `tenants` tier registry.
 * - SETTINGS_KV caches per-company settings under `org:<orgId>:settings`.
 * - HYPERDRIVE pools connections to the shared step-11 Neon database (RLS).
 * - HYPERDRIVE_ENTERPRISE is ready for the dedicated enterprise database; it
 *   borrows the shared step-11 config until the free plan has a slot (below).
 * - AI embeds passages and questions with @cf/baai/bge-m3 (1,024 dimensions).
 * - The three `ui://stockroom/*.html` widgets are self-contained React bundles,
 *   built from widgets/ by `npm run build:widgets`.
 * - Two skills (a shared `monthly-sales-review` and a per-company
 *   `company-playbook`) are served through the SDK's Skills extension.
 * - UserState is one SQLite-backed Durable Object per signed-in user, holding
 *   the draft order and the write-tool rate-limit counter. The Worker reaches
 *   its own export through `ctx.exports.UserState`, not a module variable.
 * - Query caching is turned off on every Hyperdrive config, because a cache
 *   keyed only on SQL text cannot see the company set for the transaction.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-11",
    entrypoint,
    compatibilityDate: "2026-12-13",
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      DB: bindings.d1({ id: "5438bd51-1dad-41fc-b324-73e14108219f" }),
      SETTINGS_KV: bindings.kv({ id: "a8d832b0a1b3405781f3aafd82208112" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "9d7e99f2ef6e42cc82a9749cb43b4f79",
      }),
      // The Workers Free plan caps an account at 10 Hyperdrive configs, and
      // steps 6 to 11 already use all ten. Step 11's enterprise database and
      // role exist, but its dedicated config waits for a free slot, so the
      // enterprise tier currently reads the same shared step-11 database under
      // the same per-company row-level security. Create the dedicated config
      // after deleting a graded step's Hyperdrive, then put its id here.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "9d7e99f2ef6e42cc82a9749cb43b4f79",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-11.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
