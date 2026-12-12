import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            config: true,
            miniflare: {
              bindings: {
                // Synthetic values for tests only; never a real secret.
                BETTER_AUTH_SECRET: "vitest-only-not-a-real-secret-0123456789",
                BETTER_AUTH_URL: "http://localhost:8787",
              },
            },
          }),
        ],
        test: {
          name: "worker",
          include: ["test/server.spec.ts"],
        },
      },
      {
        test: {
          name: "postgres",
          environment: "node",
          include: ["test/migrations.spec.ts", "test/rls.spec.ts"],
        },
      },
    ],
  },
});
