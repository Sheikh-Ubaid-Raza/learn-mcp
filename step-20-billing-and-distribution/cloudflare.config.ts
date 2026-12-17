import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/*
 * Step 20 deploys Stockroom in separate environments from one typed config.
 *
 * - development: local `cf dev` only (placeholder resource IDs are simulated locally).
 * - staging: its own Worker, auth D1, KV, queues, Workflow and Durable Objects.
 * - production: its own Worker, auth D1, KV, queues, Workflow and Durable Objects.
 *
 * All environments reuse the shared Hyperdrive (f8249994bfba4d7e846e3937fb5c921e)
 * and shared Neon business database from Step 17. Migrations stay additive and
 * backward compatible; the auth D1 and KV settings cache are separate per
 * environment. No secret values live in this file: Worker secrets are uploaded
 * per environment with `--secrets-file .secrets.<environment>`.
 *
 * Custom domains: set STOCKROOM_STAGING_DOMAIN or STOCKROOM_PRODUCTION_DOMAIN to
 * a hostname in your Cloudflare account when you own the zone; `cf deploy`
 * attaches it from `worker.domains`. Without one, the environment keeps its
 * workers.dev URL and uses it as BETTER_AUTH_URL.
 */
type EnvironmentName = "development" | "staging" | "production";

interface ResourceSet {
  workerName: string;
  d1Id: string;
  kvId: string;
  eventsQueue: string;
  orderImportsQueue: string;
  orderImportsDlq: string;
  workflowName: string;
  authUrl: string;
  domains?: string[];
}

const zeroUuid = "00000000-0000-0000-0000-000000000000";
const zeroKvId = "00000000000000000000000000000000";

const developmentResources: ResourceSet = {
  workerName: "learn-mcp-step-20-dev",
  d1Id: zeroUuid,
  kvId: zeroKvId,
  eventsQueue: "learn-mcp-step-20-dev-events",
  orderImportsQueue: "learn-mcp-step-20-dev-order-imports",
  orderImportsDlq: "learn-mcp-step-20-dev-order-imports-dlq",
  workflowName: "learn-mcp-step-20-dev-sales-report",
  authUrl: "http://localhost:5173",
};

const stagingResources: ResourceSet = {
  workerName: "learn-mcp-step-20-staging",
  // Provisioned by setup:prod; staging owns separate auth/cache resources.
  d1Id: "8a8983be-704b-420a-a4dd-f8d79691dcdf",
  kvId: "6fba0512068042468c83d738957d0eaa",
  eventsQueue: "learn-mcp-step-20-staging-events",
  orderImportsQueue: "learn-mcp-step-20-staging-order-imports",
  orderImportsDlq: "learn-mcp-step-20-staging-order-imports-dlq",
  workflowName: "learn-mcp-step-20-staging-sales-report",
  authUrl: "https://learn-mcp-step-20-staging.ubaid-stockroom.workers.dev",
};

const productionResources: ResourceSet = {
  workerName: "learn-mcp-step-20",
  d1Id: "d1fa415c-36d3-40a4-b90d-f3a2e1a8cb13",
  kvId: "41f9d238de53483fbdf2e8b8b2c7d8f1",
  eventsQueue: "learn-mcp-step-20-events",
  orderImportsQueue: "learn-mcp-step-20-order-imports",
  orderImportsDlq: "learn-mcp-step-20-order-imports-dlq",
  workflowName: "learn-mcp-step-20-sales-report",
  authUrl: "https://learn-mcp-step-20.ubaid-stockroom.workers.dev",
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
    // `production` (build default), `test` (Vitest) and unknown modes use
    // production names; local test bindings are simulated by the CLI.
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
        OrgUsage: exports.durableObject({ storage: "sqlite" }),
        CompanyEvents: exports.durableObject({ storage: "sqlite" }),
        GenerateSalesReport: exports.workflow({
          name: r.workflowName,
        }),
      },
      triggers: [
        // Free plan: all five account cron slots belong to earlier steps.
        // Queue consumers still run; no periodic outbox sweep is installed here.
        triggers.queue({ name: r.eventsQueue, maxBatchSize: 1, maxRetries: 3 }),
        triggers.queue({
          name: r.orderImportsQueue,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          deadLetterQueue: r.orderImportsDlq,
        }),
        triggers.queue({
          name: r.orderImportsDlq,
          maxBatchSize: 10,
          maxRetries: 3,
        }),
      ],
      env: {
        USER_STATE: bindings.durableObject({ worker: r.workerName, exportName: "UserState" }),
        ORG_USAGE: bindings.durableObject({ worker: r.workerName, exportName: "OrgUsage" }),
        COMPANY_EVENTS: bindings.durableObject({ worker: r.workerName, exportName: "CompanyEvents" }),
        EVENTS: bindings.queue({ name: r.eventsQueue }),
        DB: bindings.d1({ id: r.d1Id }),
        SETTINGS_KV: bindings.kv({ id: r.kvId }),
        HYPERDRIVE: bindings.hyperdrive({
          id: "f8249994bfba4d7e846e3937fb5c921e",
        }),
        HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
          id: "f8249994bfba4d7e846e3937fb5c921e",
        }),
        ORDER_IMPORTS: bindings.queue({
          name: r.orderImportsQueue,
        }),
        SALES_REPORT_WORKFLOW: bindings.workflow({
          name: r.workflowName,
          worker: r.workerName,
          exportName: "GenerateSalesReport",
        }),
        AI: bindings.ai({ dev: { remote: true } }),
        EMBEDDER_MODE: bindings.text("workers-ai"),
        ENVIRONMENT: bindings.text(environment),
        EVENTS_QUEUE_NAME: bindings.text(r.eventsQueue),
        ORDER_IMPORT_QUEUE_NAME: bindings.text(r.orderImportsQueue),
        ORDER_IMPORT_DLQ_NAME: bindings.text(r.orderImportsDlq),
        WORKFLOW_NAME: bindings.text(r.workflowName),
        BETTER_AUTH_URL: bindings.text(r.authUrl),
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
        // Stripe is optional at first deployment. Declaring these with
        // bindings.secret() would make cf refuse to create a new Worker.
        // Add STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_PRO and
        // STRIPE_PRICE_TEAM later with `cf workers secrets update`.
        // BillingEnv in src/billing.ts types them as optional and fails closed.
        CHATGPT_LISTING_MODE: bindings.text("false"),
      },
    },
  };
});
