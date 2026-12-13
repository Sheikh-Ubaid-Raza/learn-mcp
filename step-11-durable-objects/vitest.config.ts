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
                // Synthetic values for tests only; never a real secret.
                BETTER_AUTH_SECRET: "vitest-only-not-a-real-secret-0123456789",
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
          include: [
            "test/server.spec.ts",
            "test/user-state.spec.ts",
            "test/tenancy/isolation-worker.spec.ts",
          ],
        },
      },
      {
        test: {
          name: "postgres",
          environment: "node",
          include: [
            "test/migrations.spec.ts",
            "test/rls.spec.ts",
            "test/policy-search.spec.ts",
            "test/skills.spec.ts",
            "test/tenancy/tenant-helpers.spec.ts",
            "test/tenancy/cross-tenant-db.spec.ts",
          ],
        },
      },
    ],
  },
});
