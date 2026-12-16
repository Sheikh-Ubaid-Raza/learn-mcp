import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/* Step 17 has its own auth database, settings cache, queues and report Workflow.
 * Cloudflare resources belong to the account b0426decb223714368d1564836ee0c76. Hyperdrive connects to
 * the existing shared Neon database with additive, compatible migrations.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-17",
    entrypoint,
    compatibilityDate: "2026-12-16",
    // Structured logs and traces for every request, tool call, queue send/consumer and Workflow run.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
      issues: { enabled: true },
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
        persist: true,
      },
      traces: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
      },
    },
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      CompanyEvents: exports.durableObject({ storage: "sqlite" }),
      GenerateSalesReport: exports.workflow({
        name: "learn-mcp-step-17-sales-report",
      }),
    },
    triggers: [
      triggers.scheduled({ schedule: "* * * * *" }),
      triggers.queue({ name: "learn-mcp-step-17-events", maxBatchSize: 1, maxRetries: 3 }),
      triggers.queue({
        name: "learn-mcp-step-17-order-imports",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        deadLetterQueue: "learn-mcp-step-17-order-imports-dlq",
      }),
      triggers.queue({
        name: "learn-mcp-step-17-order-imports-dlq",
        maxBatchSize: 10,
        maxRetries: 3,
      }),
    ],
    env: {
      USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-17", exportName: "UserState" }),
      COMPANY_EVENTS: bindings.durableObject({ worker: "learn-mcp-step-17", exportName: "CompanyEvents" }),
      EVENTS: bindings.queue({ name: "learn-mcp-step-17-events" }),
      DB: bindings.d1({ id: "dcd8126f-652c-4c30-a58b-d43708dbee2f" }),
      SETTINGS_KV: bindings.kv({ id: "752f01ad763c4249aabfaf20a96884b7" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "f8249994bfba4d7e846e3937fb5c921e",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "f8249994bfba4d7e846e3937fb5c921e",
      }),
      ORDER_IMPORTS: bindings.queue({
        name: "learn-mcp-step-17-order-imports",
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "learn-mcp-step-17-sales-report",
        worker: "learn-mcp-step-17",
        exportName: "GenerateSalesReport",
      }),
      AI: bindings.ai({ dev: { remote: true } }),
      EMBEDDER_MODE: bindings.text("workers-ai"),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-17.ubaid-stockroom.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
      CONFIRMATION_SECRET: bindings.secret(),
    },
  },
});
