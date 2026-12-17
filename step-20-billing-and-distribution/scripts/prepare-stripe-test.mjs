import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const privateDir = path.join(root, ".cloudflare", "stripe-test");
const stateFile = path.join(privateDir, "setup.json");
const cliConfig = path.join(privateDir, "config.toml");
const apiVersion = "2026-11-18.endive";
const events = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"];
const Key = z.string().regex(/^(sk_test_|rk_test_|rkcs_test_)[A-Za-z0-9]+$/).refine((key) => key.trim() === key);
const State = z.object({ secretKey: Key, accountId: z.string().startsWith("acct_"), expiresAt: z.string(),
  claimUrl: z.url().optional(), prices: z.record(z.string(), z.string()).default({}),
  webhooks: z.record(z.string(), z.object({ id: z.string(), secret: z.string().startsWith("whsec_") })).default({}) });

function requireTest(value) {
  if (!value || value.livemode !== false) throw new Error("Stripe did not confirm test mode. Stopped without further changes.");
  return value;
}

/** Real Stripe test resources only. API/save injection enables offline tests. */
export async function provisionTestResources(state, api, save) {
  State.parse(state);
  // Restricted sandbox keys need catalog access, not financial/balance access.
  // A new sandbox can have no prices yet. The key is already test-only and
  // every returned or created resource is independently checked for live mode.
  const catalog = await api("GET", "/v1/prices?limit=1");
  if (catalog?.object !== "list" || !Array.isArray(catalog.data)) throw new Error("Stripe test catalog could not be validated. Stopped.");
  for (const price of catalog.data) requireTest(price);
  for (const [plan, cents] of [["pro", 1900], ["team", 5900]]) {
    let price;
    if (state.prices[plan]) price = await api("GET", `/v1/prices/${encodeURIComponent(state.prices[plan])}`);
    else {
      price = await api("POST", "/v1/prices", { currency: "usd", unit_amount: String(cents),
        "recurring[interval]": "month", "product_data[name]": `Stockroom ${plan === "pro" ? "Pro" : "Team"} (test)` }, `stockroom20-${state.accountId}-${plan}-v1`);
    }
    requireTest(price);
    if (!price.id?.startsWith("price_") || price.unit_amount !== cents || price.currency !== "usd" || price.recurring?.interval !== "month")
      throw new Error("Test price does not match the Step 20 plan. Stopped.");
    state.prices[plan] = price.id;
    save(state);
  }
  for (const [environment, worker] of [["production", "learn-mcp-step-20"], ["staging", "learn-mcp-step-20-staging"]]) {
    const url = `https://${worker}.ubaid-stockroom.workers.dev/billing/webhook`;
    const saved = state.webhooks[environment];
    const endpoint = saved ? await api("GET", `/v1/webhook_endpoints/${encodeURIComponent(saved.id)}`)
      : await api("POST", "/v1/webhook_endpoints", { url, api_version: apiVersion,
        ...Object.fromEntries(events.map((event, index) => [`enabled_events[${index}]`, event])) }, `stockroom20-${state.accountId}-${environment}-webhook-v1`);
    requireTest(endpoint);
    if (!endpoint.id?.startsWith("we_") || endpoint.url !== url || endpoint.status !== "enabled" || !events.every((event) => endpoint.enabled_events?.includes(event)))
      throw new Error("Test webhook does not match the Step 20 endpoint. Stopped.");
    const secret = saved?.secret ?? endpoint.secret;
    if (!secret?.startsWith("whsec_")) throw new Error("Test webhook signing secret was not returned. Stopped.");
    state.webhooks[environment] = { id: endpoint.id, secret };
    save(state);
  }
  return state;
}

function stripeCli(args, configFile = cliConfig) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run with npm run stripe:test:prepare.");
  const childEnv = { ...process.env, STRIPE_CLI_TELEMETRY_OPTOUT: "1" };
  // Isolate this sandbox from any existing login, API key or live account.
  delete childEnv.STRIPE_API_KEY;
  const result = spawnSync(process.execPath, [npm, "exec", "--yes", "--package=@stripe/cli@1.56.4", "--", "stripe",
    "--config", configFile, "--color", "off", ...args], { cwd: root, env: childEnv, encoding: "utf8", timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  if (result.status !== 0) throw new Error("Stripe CLI could not complete this operation. No provider output or credentials displayed. Check sandbox access with Stripe or request an instructor sandbox invitation.");
  return result.stdout;
}

export async function main(argv = process.argv.slice(2)) {
  if (path.resolve(process.cwd()) !== root) throw new Error("Run inside step-20-billing-and-distribution.");
  const ignored = [".cloudflare/stripe-test/setup.json", ".cloudflare/stripe-test/config.toml"]
    .every((file) => spawnSync("git", ["check-ignore", "-q", "--", file], { cwd: root }).status === 0);
  if (!ignored) throw new Error("Private sandbox files are not confirmed ignored. Stop and run audit:git.");
  fs.mkdirSync(privateDir, { recursive: true });
  stripeCli(["version"], path.join(privateDir, "version-only.toml"));
  if (argv.includes("--check")) {
    console.log("Official Stripe CLI 1.56.4 available; isolated sandbox files ignored. No account created, no Stripe resources changed and no credentials displayed.");
    return;
  }
  const save = (value) => {
    fs.writeFileSync(stateFile, JSON.stringify(State.parse(value), null, 2) + "\n", { mode: 0o600 });
  };
  let state;
  if (fs.existsSync(stateFile)) {
    state = State.parse(JSON.parse(fs.readFileSync(stateFile, "utf8")));
    if (Date.parse(state.expiresAt) <= Date.now()) throw new Error("Saved temporary sandbox has expired. Do not present it as a durable billing service; see FREE-STRIPE.md for recovery.");
    console.log("Resuming the saved test sandbox; no account or credential values displayed.");
  } else {
    if (fs.existsSync(cliConfig)) throw new Error("A private CLI profile exists without its setup record. Stop; recover that sandbox rather than creating another automatically.");
    const index = argv.indexOf("--email");
    const email = z.email().parse(index >= 0 ? argv[index + 1] : undefined);
    const output = stripeCli(["sandbox", "create", "--email", email, "--non-interactive"]);
    // CLI output contains credentials. Parse locally; never echo it or errors.
    const start = output.indexOf("{"); const end = output.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("Stripe did not return sandbox setup data. Stop; no signup or country eligibility is assumed.");
    const created = JSON.parse(output.slice(start, end + 1));
    state = State.parse({ secretKey: created.secret_key, accountId: created.account_id,
      expiresAt: created.expires_at, ...(created.claim_url ? { claimUrl: created.claim_url } : {}), prices: {}, webhooks: {} });
    save(state);
    console.log("Temporary test sandbox created. Credentials saved privately, not displayed.");
  }
  if (!Number.isFinite(Date.parse(state.expiresAt))) throw new Error("Sandbox expiry is unknown. Stop and verify it privately.");
  const api = async (method, resource, data, idempotency) => {
    const response = await fetch(`https://api.stripe.com${resource}`, { method,
      headers: { Authorization: `Bearer ${state.secretKey}`, "Stripe-Version": apiVersion,
        ...(data ? { "Content-Type": "application/x-www-form-urlencoded" } : {}), ...(idempotency ? { "Idempotency-Key": idempotency } : {}) },
      ...(data ? { body: new URLSearchParams(data) } : {}), signal: AbortSignal.timeout(20000) });
    if (!response.ok) {
      await response.body?.cancel();
      const endpoint = resource.startsWith("/v1/prices") ? "/v1/prices" : "/v1/webhook_endpoints";
      throw new Error(`Stripe test API ${method} ${endpoint} HTTP ${response.status}. Setup stopped; check that endpoint's test API permissions. No credentials displayed.`);
    }
    return response.json();
  };
  await provisionTestResources(state, api, save);
  console.log("Prepared test-only Pro/Team prices and both signed webhook destinations. No real payment, live activation, Cloudflare update, client sign-in or purchase performed.");
  console.log(`Temporary sandbox expires: ${state.expiresAt}.`);
  console.log("Open .cloudflare/stripe-test/setup.json privately to copy values into the Cloudflare secret prompts in FREE-STRIPE.md. Do not share, screenshot or commit either private sandbox file.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    // Zod/JSON/provider errors may contain input. Only our fixed messages escape.
    const safe = error instanceof Error && !["ZodError", "SyntaxError"].includes(error.name);
    console.error(safe ? error.message : "Sandbox input/setup data could not be validated. Values withheld. Supply --email with your real address or inspect your private setup file locally.");
    process.exitCode = 1;
  });
}
