import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 06 runs the sales server in production:
 * - D1 holds Better Auth data only.
 * - Hyperdrive pools the connections to the Neon production branch.
 * - The Worker never holds a database connection string; Hyperdrive does.
 * - Query caching is turned off on the Hyperdrive config (see NOTES.md), because
 *   a cache keyed only on SQL text cannot see the company set for the transaction.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-06",
    entrypoint,
    compatibilityDate: "2026-12-10",
    env: {
      DB: bindings.d1({ id: "f6000137-b4cf-4aa7-b1c0-19df012ae521" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "c35c09e82ee146d9986b9040f877341c",
        // For `cf dev`, the Cloudflare Vite plugin reads the local connection
        // string from CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
        // in .env (git-ignored). Nothing secret belongs in this file.
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-06.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
