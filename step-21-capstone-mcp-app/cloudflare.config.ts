import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/*
 * Step 21 (Capstone): Stockroom Inventory.
 *
 * - development: local `cf dev` only (placeholder resource IDs simulated locally).
 * - staging: its own Worker, auth D1, Hyperdrive, Queues, and Durable Object.
 * - production: its own Worker, auth D1, Hyperdrive, Queues, and Durable Object.
 *
 * Only the four selected extras are provisioned:
 *   1. pgvector semantic search (Workers AI + Neon pgvector under tenant RLS)
 *   2. Skills over MCP + plain-tool fallback (Neon company_playbooks + bundled skill)
 *   3. SQLite Durable Object UserState (multi-turn PO drafts + per-user rate limits)
 *   4. Queues (bounded CSV imports + DLQ with failed-row reporting)
 *
 * Omitted extras (KV cache, Workflows, Tasks, Events, SSO, Enterprise DB,
 * Stripe billing) are intentionally absent.
 */
type EnvironmentName = "development" | "staging" | "production";

interface ResourceSet {
  workerName: string;
  d1Id: string;
  hyperdriveId: string;
  importsQueue: string;
  importsDlq: string;
  authUrl: string;
  domains?: string[];
}

const zeroUuid = "00000000-0000-0000-0000-000000000000";
const zeroHyperdriveId = "00000000000000000000000000000000";

const developmentResources: ResourceSet = {
  workerName: "learn-mcp-step-21-dev",
  d1Id: zeroUuid,
  hyperdriveId: zeroHyperdriveId,
  importsQueue: "learn-mcp-step-21-dev-inventory-imports",
  importsDlq: "learn-mcp-step-21-dev-inventory-imports-dlq",
  authUrl: "http://localhost:5173",
};

const stagingResources: ResourceSet = {
  workerName: "learn-mcp-step-21-staging",
  d1Id: "27383056-471f-4aad-afc9-5baf08a70b0b",
  hyperdriveId: "dd06a948bb934e72a1010ca17a96852b",
  importsQueue: "learn-mcp-step-21-staging-inventory-imports",
  importsDlq: "learn-mcp-step-21-staging-inventory-imports-dlq",
  authUrl: "https://learn-mcp-step-21-staging.ubaid-stockroom.workers.dev",
};

const productionResources: ResourceSet = {
  workerName: "learn-mcp-step-21",
  d1Id: "9181ec54-f454-49fe-91b0-89fd639f510a",
  hyperdriveId: "96e18a11a5ba4e419a20ca1adefe8c0f",
  importsQueue: "learn-mcp-step-21-inventory-imports",
  importsDlq: "learn-mcp-step-21-inventory-imports-dlq",
  authUrl: "https://learn-mcp-step-21.ubaid-stockroom.workers.dev",
};

function configuredDomain(hostname: string | undefined): string | undefined {
  const value = hostname?.trim();
  return value ? value : undefined;
}

function resourcesFor(mode: string | undefined): {
  name: EnvironmentName;
  resources: ResourceSet;
} {
  switch (mode) {
    case "staging": {
      const domain = configuredDomain(process.env.STOCKROOM_STAGING_DOMAIN);
      return {
        name: "staging",
        resources: {
          ...stagingResources,
          authUrl: domain
            ? `https://${domain}`
            : stagingResources.authUrl,
          ...(domain ? { domains: [domain] } : {}),
        },
      };
    }
    case "development":
      return { name: "development", resources: developmentResources };
    case "production":
    case "test":
    default: {
      const domain = configuredDomain(process.env.STOCKROOM_PRODUCTION_DOMAIN);
      return {
        name: "production",
        resources: {
          ...productionResources,
          authUrl: domain ? `https://${domain}` : productionResources.authUrl,
          ...(domain ? { domains: [domain] } : {}),
        },
      };
    }
  }
}

export default defineConfig(({ mode }) => {
  const { name: environment, resources: r } = resourcesFor(mode);
  const domains = r.domains;

  return {
    accountId: "b0426decb223714368d1564836ee0c76",
    worker: {
      name: r.workerName,
      entrypoint,
      compatibilityDate: "2026-12-17",
      ...(domains ? { domains } : {}),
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
      },
      triggers: [
        triggers.queue({
          name: r.importsQueue,
          maxBatchSize: 5,
          maxBatchTimeout: 5,
          maxRetries: 2,
          deadLetterQueue: r.importsDlq,
        }),
        triggers.queue({
          name: r.importsDlq,
          maxBatchSize: 5,
          maxRetries: 1,
        }),
      ],
      env: {
        USER_STATE: bindings.durableObject({
          worker: r.workerName,
          exportName: "UserState",
        }),
        DB: bindings.d1({ id: r.d1Id }),
        HYPERDRIVE: bindings.hyperdrive({ id: r.hyperdriveId }),
        INVENTORY_IMPORTS: bindings.queue({ name: r.importsQueue }),
        AI: bindings.ai({ dev: { remote: true } }),
        EMBEDDER_MODE: bindings.text("workers-ai"),
        ENVIRONMENT: bindings.text(environment),
        IMPORT_QUEUE_NAME: bindings.text(r.importsQueue),
        IMPORT_DLQ_NAME: bindings.text(r.importsDlq),
        BETTER_AUTH_URL: bindings.text(r.authUrl),
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
      },
    },
  };
});
