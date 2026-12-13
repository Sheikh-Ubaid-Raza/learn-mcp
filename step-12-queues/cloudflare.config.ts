import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 12 keeps step 11's multi-tenant sales server, pgvector search, Generative
 * UI, Skills over MCP and per-user Durable Object, and adds background CSV
 * order imports:
 * - D1 holds Better Auth data and the `tenants` tier registry.
 * - SETTINGS_KV caches per-company settings under `org:<orgId>:settings`.
 * - HYPERDRIVE pools connections to the shared Neon database (RLS).
 * - ORDER_IMPORTS is the producer binding for the main import queue; the two
 *   queue triggers below consume it and its dead-letter queue. One message is
 *   one batch of rows (at most 50), so a bad batch retries alone.
 * - AI embeds passages and questions with @cf/baai/bge-m3 (1,024 dimensions).
 * - The three `ui://stockroom/*.html` widgets are self-contained React bundles,
 *   built from widgets/ by `npm run build:widgets`.
 * - Two skills (a shared `monthly-sales-review` and a per-company
 *   `company-playbook`) are served through the SDK's Skills extension.
 * - UserState is one SQLite-backed Durable Object per signed-in user.
 *
 * Resource note: the Workers Free plan caps an account at 10 Hyperdrive
 * configs, and steps 6 to 11 already use all ten. Step 12 therefore shares
 * step 11's Hyperdrive config and Neon database (the `imports` and
 * `import_rows` tables live beside the sales tables under the same RLS and
 * connector role) instead of deleting an earlier step's live config. Delete a
 * graded step's Hyperdrive and create this step's own config when a slot frees,
 * then point HYPERDRIVE and HYPERDRIVE_ENTERPRISE at it.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-12",
    entrypoint,
    compatibilityDate: "2026-12-13",
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
    },
    triggers: [
      triggers.queue({
        name: "learn-mcp-step-12-order-imports",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        deadLetterQueue: "learn-mcp-step-12-order-imports-dlq",
      }),
      triggers.queue({
        name: "learn-mcp-step-12-order-imports-dlq",
        maxBatchSize: 10,
        maxRetries: 3,
      }),
    ],
    env: {
      DB: bindings.d1({ id: "38f4cd62-ebd4-408d-a100-f07d03f097a7" }),
      SETTINGS_KV: bindings.kv({ id: "cd24de02f4264ba8b39ce1300525e262" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "9d7e99f2ef6e42cc82a9749cb43b4f79",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "9d7e99f2ef6e42cc82a9749cb43b4f79",
      }),
      ORDER_IMPORTS: bindings.queue({
        name: "learn-mcp-step-12-order-imports",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-12.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
