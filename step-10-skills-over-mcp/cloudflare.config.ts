import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 10 keeps step 09's multi-tenant sales server, its pgvector search and its
 * Generative UI, and adds Skills over MCP:
 * - D1 holds Better Auth data and the `tenants` tier registry.
 * - SETTINGS_KV caches per-company settings under `org:<orgId>:settings`.
 * - HYPERDRIVE pools connections to the shared step-10 Neon database (RLS).
 * - HYPERDRIVE_ENTERPRISE pools connections to the dedicated enterprise database.
 * - AI embeds passages and questions with @cf/baai/bge-m3 (1,024 dimensions).
 * - The three `ui://stockroom/*.html` widgets are self-contained React bundles,
 *   built from widgets/ by `npm run build:widgets`.
 * - Two skills (a shared `monthly-sales-review` and a per-company
 *   `company-playbook`) are served through the SDK's Skills extension.
 * - Query caching is turned off on every Hyperdrive config, because a cache
 *   keyed only on SQL text cannot see the company set for the transaction.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-10",
    entrypoint,
    compatibilityDate: "2026-12-13",
    env: {
      DB: bindings.d1({ id: "c0d4bb31-8331-43e6-9817-21f343376ab2" }),
      SETTINGS_KV: bindings.kv({ id: "8f74f9e77e934ffc9bb2e287a0f535a4" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "908e9835da12468daa393688b22e0569",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "6f4f1ccd4b5d4701941e083959a9b52b",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-10.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
