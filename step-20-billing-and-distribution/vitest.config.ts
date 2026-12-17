import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            config: true,
            remoteBindings: false,
            miniflare: {
              bindings: {
                // Synthetic test values only; never real secrets.
                BETTER_AUTH_SECRET: "test-only-vitest-auth-secret-0123456789",
                CONFIRMATION_SECRET: "test-only-vitest-confirmation-secret-0123456789",
                BETTER_AUTH_URL: "http://localhost:8787",
                // Deterministic embedder: tests and CI never call Workers AI.
                EMBEDDER_MODE: "test",
              },
              hyperdrives: {
                // Synthetic local placeholders for Vitest worker pool startup.
                HYPERDRIVE: "postgres://postgres:postgres@127.0.0.1:5432/postgres",
                HYPERDRIVE_ENTERPRISE:
                  "postgres://postgres:postgres@127.0.0.1:5432/postgres",
              },
            },
          }),
        ],
        test: {
          name: "worker",
          // Worker tests boot a Miniflare isolate per file; on a slow or
          // contended laptop the 5s default is too tight for D1/OAuth flows.
          testTimeout: 20_000,
          hookTimeout: 60_000,
          include: [
            "test/server.spec.ts",
            "test/user-state.spec.ts",
            "test/company-events.spec.ts",
            "test/security.spec.ts",
            "test/billing-usage.spec.ts",
            "test/tenancy/isolation-worker.spec.ts",
          ],
        },
      },
      {
        test: {
          name: "postgres",
          environment: "node",
          // PGlite boots a full Postgres in WASM; running several databases in
          // parallel makes startup exceed the hook timeout on small CI runners.
          fileParallelism: false,
          hookTimeout: 60_000,
          testTimeout: 30_000,
          include: [
            "test/migrations.spec.ts",
            "test/billing.spec.ts",
            "test/stripe-test-setup.spec.mjs",
            "test/events.spec.ts",
            "test/rls.spec.ts",
            "test/policy-search.spec.ts",
            "test/skills.spec.ts",
            "test/order-imports.spec.ts",
            "test/sales-reports.spec.ts",
            "test/observability.spec.ts",
            "test/evals.spec.ts",
            "test/dashboard.spec.ts",
            "test/tenancy/tenant-helpers.spec.ts",
            "test/tenancy/cross-tenant-db.spec.ts",
          ],
        },
      },
    ],
  },
});
