import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 08 keeps step 07's multi-tenant sales server and adds search by meaning:
 * - D1 holds Better Auth data and the `tenants` tier registry.
 * - SETTINGS_KV caches per-company settings under `org:<orgId>:settings`.
 * - HYPERDRIVE pools connections to the shared step-08 Neon database (RLS).
 * - HYPERDRIVE_ENTERPRISE pools connections to the dedicated enterprise database.
 * - AI embeds passages and questions with @cf/baai/bge-m3 (1,024 dimensions).
 * - EMBEDDER_MODE selects the real model ("workers-ai") or the deterministic
 *   test embedder ("test"); tests override it, production never should.
 * - Query caching is turned off on every Hyperdrive config, because a cache
 *   keyed only on SQL text cannot see the company set for the transaction.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-08",
    entrypoint,
    compatibilityDate: "2026-12-12",
    env: {
      DB: bindings.d1({ id: "8d129332-0222-4e64-b09e-ce464c6c7a57" }),
      SETTINGS_KV: bindings.kv({ id: "13f1b37d6c904977859873d68d579cd5" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "2bf708e17e4e4186838ca67ab93778be",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "607ce41fe1284f4690429bd0165a7dd1",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-08.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
