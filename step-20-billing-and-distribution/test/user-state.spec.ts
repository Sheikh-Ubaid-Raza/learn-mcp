import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
// Draft/rate-limit tests isolate per-user state from the separate billing gate.
vi.mock("../src/billing", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/billing")>(),
  checkToolBilling: vi.fn(async () => ({ allowed: true })),
}));
import migrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../migrations/0002_tenants.sql?raw";

import securityMigrationSql from "../migrations/0003_security.sql?raw";
interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function applyAuthMigrations() {
  for (const sql of [migrationSql, tenantsMigrationSql, securityMigrationSql]) {
    const statements = sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      await env.DB.prepare(stmt).run();
    }
  }
}

async function pkceChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function extractCookies(res: Response): string {
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie") ?? ""].filter(Boolean);
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function mintOAuthAccessToken(cookie: string): Promise<string> {
  const regRes = await SELF.fetch("http://localhost:8787/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "UserState Vitest Client",
      application_type: "native",
      redirect_uris: ["http://localhost:9999/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status, await regRes.clone().text()).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "user_state_pkce_verifier_0123456789abcdefghijklmnopqrstuv";
  const challenge = await pkceChallenge(verifier);

  const authUrl = new URL("http://localhost:8787/api/auth/oauth2/authorize");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", client.client_id);
  authUrl.searchParams.set("redirect_uri", "http://localhost:9999/callback");
  authUrl.searchParams.set("scope", "openid profile email stockroom:read stockroom:write stockroom:admin");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", "user-state");
  authUrl.searchParams.set("resource", "http://localhost:8787/mcp");

  const authRes = await SELF.fetch(authUrl.toString(), {
    headers: { cookie },
    redirect: "manual",
  });
  expect(authRes.status).toBe(302);
  let location = authRes.headers.get("location") ?? "";
  const extraCookies = extractCookies(authRes);
  const consentCookie = [cookie, extraCookies].filter(Boolean).join("; ");

  if (location.includes("/consent")) {
    const consentPageUrl = new URL(location, "http://localhost:8787");
    const consentRes = await SELF.fetch(
      "http://localhost:8787/api/auth/oauth2/consent",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8787",
          cookie: consentCookie,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: consentPageUrl.search.slice(1),
        }),
      },
    );
    expect(consentRes.status, await consentRes.clone().text()).toBe(200);
    const consentData = (await consentRes.json()) as {
      redirectURI?: string;
      url?: string;
    };
    location = consentData.redirectURI ?? consentData.url ?? "";
  }

  const callbackUrl = new URL(location);
  const code = callbackUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenRes = await SELF.fetch("http://localhost:8787/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: "http://localhost:9999/callback",
      client_id: client.client_id,
      code_verifier: verifier,
      resource: "http://localhost:8787/mcp",
    }),
  });
  expect(tokenRes.status, await tokenRes.clone().text()).toBe(200);
  const tokenJson = (await tokenRes.json()) as { access_token: string };
  return tokenJson.access_token;
}

async function signUpUser(params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ token: string; userId: string; orgId: string; cookie: string }> {
  const res = await SELF.fetch("http://localhost:8787/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const json = (await res.json()) as { user: { id: string } };
  const cookie = extractCookies(res);

  const memberRow = await env.DB.prepare(
    `SELECT organizationId FROM member WHERE userId = ? LIMIT 1`,
  )
    .bind(json.user.id)
    .first<{ organizationId: string }>();
  expect(memberRow?.organizationId).toBeTruthy();

  const token = await mintOAuthAccessToken(cookie);
  return {
    token,
    userId: json.user.id,
    orgId: memberRow!.organizationId,
    cookie,
  };
}

async function mcpCall(
  body: Record<string, unknown>,
  token: string,
): Promise<{ status: number; json: JsonRpcResponse; raw: string }> {
  const res = await SELF.fetch("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      host: "localhost:8787",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (text.trim().startsWith("{")) {
    const pending = JSON.parse(text) as { result?: { structuredContent?: { confirmationRequired?: boolean; confirmationToken?: string } } };
    if (pending.result?.structuredContent?.confirmationRequired) {
      const retry = structuredClone(body) as { id?: number; params: { arguments?: Record<string, unknown> } };
      retry.id = Number(retry.id ?? 0) + 10000;
      retry.params.arguments = { ...retry.params.arguments, confirmationToken: pending.result.structuredContent.confirmationToken, confirmation: "CONFIRM" };
      return mcpCall(retry, token);
    }
  }
  let json: JsonRpcResponse;
  if (text.trim().startsWith("{")) {
    json = JSON.parse(text) as JsonRpcResponse;
  } else {
    const dataLines = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((d) => d && d !== "[DONE]");
    json = JSON.parse(dataLines[dataLines.length - 1] ?? "{}") as JsonRpcResponse;
  }
  return { status: res.status, json, raw: text };
}

function callTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  id = 1,
) {
  return mcpCall(
    {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    },
    token,
  );
}

beforeAll(async () => {
  await applyAuthMigrations();
});

describe("Step 13 per-user Durable Object state", () => {
  it("builds, reviews and clears a draft over several calls", async () => {
    const user = await signUpUser({
      name: "Draft Owner",
      email: "draft-owner@durable.test",
      password: "Password123!",
    });

    const first = await callTool(user.token, "add_to_draft", {
      customerId: "cust_01",
      orderDate: "2026-12-13",
      items: [
        { productId: "prod_01", quantity: 2 },
        { productId: "prod_02", quantity: 1 },
      ],
    });
    expect(first.json.result?.isError).not.toBe(true);
    expect(first.json.result?.structuredContent).toMatchObject({
      exists: true,
      itemCount: 2,
      totalUnits: 3,
      readyToSubmit: true,
    });

    // A second call adds to the same draft and increases an existing line.
    const second = await callTool(user.token, "add_to_draft", {
      items: [{ productId: "prod_01", quantity: 3 }],
    });
    expect(second.json.result?.isError).not.toBe(true);
    expect(second.json.result?.structuredContent).toMatchObject({
      itemCount: 2,
      totalUnits: 6,
    });

    const view = await callTool(user.token, "view_draft");
    expect(view.json.result?.isError).not.toBe(true);
    expect(view.json.result?.content?.[0]?.text).toContain("prod_01 x 5");
    expect(view.json.result?.content?.[0]?.text).toContain(
      "Ready to submit",
    );

    const cleared = await callTool(user.token, "clear_draft");
    expect(cleared.json.result?.structuredContent).toEqual({ cleared: true });

    const after = await callTool(user.token, "view_draft");
    expect(after.json.result?.content?.[0]?.text).toContain(
      "There is no draft order",
    );
  });

  it("refuses to submit an incomplete draft and keeps it saved", async () => {
    const user = await signUpUser({
      name: "Incomplete Draft",
      email: "incomplete-draft@durable.test",
      password: "Password123!",
    });

    const noDraft = await callTool(user.token, "submit_draft");
    expect(noDraft.json.result?.isError).toBe(true);
    expect(noDraft.json.result?.content?.[0]?.text).toContain(
      "no draft order",
    );

    await callTool(user.token, "add_to_draft", {
      items: [{ productId: "prod_01", quantity: 1 }],
    });

    const incomplete = await callTool(user.token, "submit_draft");
    expect(incomplete.json.result?.isError).toBe(true);
    expect(incomplete.json.result?.content?.[0]?.text).toContain(
      "not ready to submit",
    );
    expect(incomplete.json.result?.content?.[0]?.text).toContain(
      "still saved",
    );

    const view = await callTool(user.token, "view_draft");
    expect(view.json.result?.structuredContent).toMatchObject({
      exists: true,
      readyToSubmit: false,
    });
  });

  it("allows exactly 20 write calls per minute under truly simultaneous calls", async () => {
    const user = await signUpUser({
      name: "Rate Limited",
      email: "rate-limited@durable.test",
      password: "Password123!",
    });

    // 25 calls start together. If the count were not strongly consistent, more
    // than 20 would pass; the Durable Object must let exactly 20 through.
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        callTool(
          user.token,
          "add_to_draft",
          {
            items: [
              { productId: `prod_parallel_${index}`, quantity: 1 },
            ],
          },
          index + 1,
        ),
      ),
    );

    const allowed = results.filter((r) => r.json.result?.isError !== true);
    const limited = results.filter((r) => r.json.result?.isError === true);

    expect(
      allowed.length,
      results.map((r) => r.raw).join("\n---\n"),
    ).toBe(20);
    expect(limited.length).toBe(5);
    for (const response of limited) {
      expect(response.json.result?.content?.[0]?.text).toContain(
        "Rate limit reached",
      );
      expect(response.json.result?.structuredContent).toMatchObject({
        error: "rate_limited",
        limit: 20,
        remaining: 0,
      });
    }

    // A different user has their own counter and is not limited.
    const other = await signUpUser({
      name: "No Limit Neighbour",
      email: "no-limit-neighbour@durable.test",
      password: "Password123!",
    });
    const otherCall = await callTool(other.token, "add_to_draft", {
      items: [{ productId: "prod_other", quantity: 1 }],
    });
    expect(otherCall.json.result?.isError).not.toBe(true);
  });

  it("keeps one user's draft apart in two companies", async () => {
    const companyA = await signUpUser({
      name: "Shared Person A",
      email: "shared-person-a@durable.test",
      password: "Password123!",
    });
    const companyB = await signUpUser({
      name: "Company B Owner",
      email: "company-b-owner@durable.test",
      password: "Password123!",
    });

    // The same user joins company B as a second membership.
    await env.DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, 'member', ?)`,
    )
      .bind(
        `mem_${crypto.randomUUID().slice(0, 12)}`,
        companyB.orgId,
        companyA.userId,
        Date.now(),
      )
      .run();

    // Mint a second token for the same user with company B active.
    await env.DB.prepare(
      `UPDATE session SET activeOrganizationId = ? WHERE userId = ?`,
    )
      .bind(companyB.orgId, companyA.userId)
      .run();
    const tokenInB = await mintOAuthAccessToken(companyA.cookie);

    await callTool(companyA.token, "add_to_draft", {
      items: [{ productId: "prod_company_a", quantity: 1 }],
    });

    const inB = await callTool(tokenInB, "view_draft");
    expect(inB.json.result?.structuredContent).toMatchObject({
      exists: false,
    });

    await callTool(tokenInB, "add_to_draft", {
      items: [{ productId: "prod_company_b", quantity: 2 }],
    });

    const inA = await callTool(companyA.token, "view_draft");
    expect(inA.json.result?.content?.[0]?.text).toContain(
      "prod_company_a x 1",
    );
    expect(inA.json.result?.content?.[0]?.text).not.toContain(
      "prod_company_b",
    );

    const inBAfter = await callTool(tokenInB, "view_draft");
    expect(inBAfter.json.result?.content?.[0]?.text).toContain(
      "prod_company_b x 2",
    );
    expect(inBAfter.json.result?.content?.[0]?.text).not.toContain(
      "prod_company_a",
    );
  });
});
