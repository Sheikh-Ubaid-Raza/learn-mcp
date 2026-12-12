import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 09 keeps step 08's multi-tenant sales server and adds Generative UI:
 * - D1 holds Better Auth data and the `tenants` tier registry.
 * - SETTINGS_KV caches per-company settings under `org:<orgId>:settings`.
 * - HYPERDRIVE pools connections to the shared step-09 Neon database (RLS).
 * - HYPERDRIVE_ENTERPRISE pools connections to the dedicated enterprise database.
 * - AI embeds passages and questions with @cf/baai/bge-m3 (1,024 dimensions).
 * - The three `ui://stockroom/*.html` widgets are self-contained React bundles,
 *   built from widgets/ by `npm run build:widgets`.
 * - Query caching is turned off on every Hyperdrive config, because a cache
 *   keyed only on SQL text cannot see the company set for the transaction.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-09",
    entrypoint,
    compatibilityDate: "2026-12-12",
    env: {
      DB: bindings.d1({ id: "74f81688-5a58-4a5d-acf8-cb7d2d4e29ef" }),
      SETTINGS_KV: bindings.kv({ id: "2accdce715424d3db73264f8de119ad9" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "80286c88583b45f3bfcf1ef66a41948a",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "7e26ce2f4fd9417583ef53cd18b15933",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-09.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
