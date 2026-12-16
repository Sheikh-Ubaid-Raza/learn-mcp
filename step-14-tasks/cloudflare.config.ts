import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/* Step 14 has its own auth database, settings cache, queues and report Workflow.
 * Cloudflare resources belong to the second account. Hyperdrive connects to
 * the existing shared Neon database with additive, compatible migrations.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-14",
    entrypoint,
    compatibilityDate: "2026-12-15",
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      GenerateSalesReport: exports.workflow({
        name: "learn-mcp-step-14-sales-report",
      }),
    },
    triggers: [
      triggers.queue({
        name: "learn-mcp-step-14-order-imports",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        deadLetterQueue: "learn-mcp-step-14-order-imports-dlq",
      }),
      triggers.queue({
        name: "learn-mcp-step-14-order-imports-dlq",
        maxBatchSize: 10,
        maxRetries: 3,
      }),
    ],
    env: {
      DB: bindings.d1({ id: "822e6d48-a8a5-4e91-a8a1-49fd4211aecc" }),
      SETTINGS_KV: bindings.kv({ id: "def6459ead434f4c87802c96d6584035" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "f8249994bfba4d7e846e3937fb5c921e",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "f8249994bfba4d7e846e3937fb5c921e",
      }),
      ORDER_IMPORTS: bindings.queue({
        name: "learn-mcp-step-14-order-imports",
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "learn-mcp-step-14-sales-report",
        worker: "learn-mcp-step-14",
        exportName: "GenerateSalesReport",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-14.ubaid-stockroom.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
