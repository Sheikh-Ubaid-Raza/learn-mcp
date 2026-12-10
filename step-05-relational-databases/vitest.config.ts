import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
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
          include: ["test/migrations.spec.ts"],
        },
      },
    ],
  },
});
