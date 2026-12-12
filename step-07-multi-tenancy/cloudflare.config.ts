import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Step 07 makes the sales server multi-tenant by design:
 * - D1 holds Better Auth data and the `tenants` tier registry.
 * - SETTINGS_KV caches per-company settings under `org:<orgId>:settings`.
 * - HYPERDRIVE pools connections to the shared step-07 Neon branch (RLS).
 * - HYPERDRIVE_ENTERPRISE pools connections to the dedicated enterprise Neon DB.
 * - Query caching is turned off on every Hyperdrive config.
 */
export default defineConfig({
  worker: {
    name: "learn-mcp-step-07",
    entrypoint,
    compatibilityDate: "2026-12-12",
    env: {
      DB: bindings.d1({ id: "827b7e00-0c8b-4a4c-a4e7-ac5c51edc116" }),
      SETTINGS_KV: bindings.kv({ id: "d16e1b3d354742fb81a5c0f889dec616" }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "9efd591ce4e34f24ba114e3ac5c5ec3f",
      }),
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "57e54e5b14334164a42e7db771c0cecd",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-07.ubaidkamal62.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
