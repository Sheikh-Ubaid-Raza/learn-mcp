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
                BETTER_AUTH_SECRET: "test-only-vitest-auth-secret-0123456789",
                CONFIRMATION_SECRET: "test-only-vitest-confirmation-secret-0123456789",
                BETTER_AUTH_URL: "http://localhost:8787",
                EMBEDDER_MODE: "test",
              },
              hyperdrives: {
                HYPERDRIVE: "postgres://postgres:postgres@127.0.0.1:5432/postgres",
              },
            },
          }),
        ],
        test: {
          name: "worker",
          testTimeout: 20_000,
          hookTimeout: 60_000,
          include: [
            "test/user-state.spec.ts",
            "test/security.spec.ts",
            "test/tenancy/isolation-worker.spec.ts",
          ],
        },
      },
      {
        test: {
          name: "postgres",
          environment: "node",
          fileParallelism: false,
          hookTimeout: 60_000,
          testTimeout: 30_000,
          include: [
            "test/migrations.spec.ts",
            "test/inventory.spec.ts",
            "test/inventory-imports.spec.ts",
            "test/policy-search.spec.ts",
            "test/skills.spec.ts",
            "test/observability.spec.ts",
            "test/evals.spec.ts",
            "test/tenancy/tenant-helpers.spec.ts",
            "test/tenancy/cross-tenant-db.spec.ts",
          ],
        },
      },
    ],
  },
});
