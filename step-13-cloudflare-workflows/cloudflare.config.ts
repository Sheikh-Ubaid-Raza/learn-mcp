import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 13 keeps step 12's multi-tenant sales server, pgvector search, Generative
 * UI, Skills over MCP, per-user Durable Object and background order imports,
 * and adds durable year-end sales reports:
 * - GenerateSalesReport is a Workflow exported by this same Worker and bound as
 *   SALES_REPORT_WORKFLOW, so tools can start a run and send its approval event.
 * - D1 holds Better Auth data and the `tenants` tier registry.
 * - SETTINGS_KV caches per-company settings under `org:<orgId>:settings`.
 * - HYPERDRIVE pools connections to the shared Neon database (RLS).
 * - ORDER_IMPORTS is the producer binding for the main import queue; the two
 *   queue triggers below consume it and its dead-letter queue.
 * - AI embeds passages and questions with @cf/baai/bge-m3 (1,024 dimensions).
 * - The three `ui://stockroom/*.html` widgets are self-contained React bundles.
 * - UserState is one SQLite-backed Durable Object per signed-in user.
 *
 * Resource note: the Workers Free plan caps an account at 10 Hyperdrive
 * configs, and steps 6 to 12 already use all ten. Step 13 therefore shares
 * step 11's Hyperdrive config and Neon database (the `sales_reports` table
 * lives beside the sales and import tables under the same RLS and connector
 * role) instead of deleting an earlier step's live config. Delete a graded
 * step's Hyperdrive and create this step's own config when a slot frees, then
 * point HYPERDRIVE and HYPERDRIVE_ENTERPRISE at it.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-13",
    entrypoint,
    compatibilityDate: "2026-12-13",
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      GenerateSalesReport: exports.workflow({
        name: "learn-mcp-step-13-sales-report",
      }),
    },
    triggers: [
      triggers.queue({
        name: "learn-mcp-step-13-order-imports",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        deadLetterQueue: "learn-mcp-step-13-order-imports-dlq",
      }),
      triggers.queue({
        name: "learn-mcp-step-13-order-imports-dlq",
        maxBatchSize: 10,
        maxRetries: 3,
      }),
    ],
    env: {
      DB: bindings.d1({ id: "f2f37e05-5738-440b-9d68-a274cdcfc843" }),
      SETTINGS_KV: bindings.kv({ id: "abed24fc87054c82bd5a0c79451eb97e" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "9d7e99f2ef6e42cc82a9749cb43b4f79",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "9d7e99f2ef6e42cc82a9749cb43b4f79",
      }),
      ORDER_IMPORTS: bindings.queue({
        name: "learn-mcp-step-13-order-imports",
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "learn-mcp-step-13-sales-report",
        worker: "learn-mcp-step-13",
        exportName: "GenerateSalesReport",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-13.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
