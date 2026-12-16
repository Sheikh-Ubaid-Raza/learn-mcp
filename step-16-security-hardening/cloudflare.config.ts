import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/* Step 16 has its own auth database, settings cache, queues and report Workflow.
 * Cloudflare resources belong to the account b0426decb223714368d1564836ee0c76. Hyperdrive connects to
 * the existing shared Neon database with additive, compatible migrations.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-16",
    entrypoint,
    compatibilityDate: "2026-12-16",
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      CompanyEvents: exports.durableObject({ storage: "sqlite" }),
      GenerateSalesReport: exports.workflow({
        name: "learn-mcp-step-16-sales-report",
      }),
    },
    triggers: [
      triggers.scheduled({ schedule: "* * * * *" }),
      triggers.queue({ name: "learn-mcp-step-16-events", maxBatchSize: 1, maxRetries: 3 }),
      triggers.queue({
        name: "learn-mcp-step-16-order-imports",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        deadLetterQueue: "learn-mcp-step-16-order-imports-dlq",
      }),
      triggers.queue({
        name: "learn-mcp-step-16-order-imports-dlq",
        maxBatchSize: 10,
        maxRetries: 3,
      }),
    ],
    env: {
      USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-16", exportName: "UserState" }),
      COMPANY_EVENTS: bindings.durableObject({ worker: "learn-mcp-step-16", exportName: "CompanyEvents" }),
      EVENTS: bindings.queue({ name: "learn-mcp-step-16-events" }),
      DB: bindings.d1({ id: "447a305b-848e-4471-8b34-7369497ac999" }),
      SETTINGS_KV: bindings.kv({ id: "aa16da3583a3463aae3ba7450e8e1fc2" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "f8249994bfba4d7e846e3937fb5c921e",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "f8249994bfba4d7e846e3937fb5c921e",
      }),
      ORDER_IMPORTS: bindings.queue({
        name: "learn-mcp-step-16-order-imports",
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "learn-mcp-step-16-sales-report",
        worker: "learn-mcp-step-16",
        exportName: "GenerateSalesReport",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-16.ubaid-stockroom.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
      CONFIRMATION_SECRET: bindings.secret(),
    },
  },
});
