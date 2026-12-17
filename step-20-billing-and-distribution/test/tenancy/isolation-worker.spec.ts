import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../../src/billing", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/billing")>(),
  checkToolBilling: vi.fn(async () => ({ allowed: true })),
}));
import migrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";

import securityMigrationSql from "../../migrations/0003_security.sql?raw";
interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: {
    tools?: Array<{
      name: string;
      inputSchema?: { properties?: Record<string, unknown> };
    }>;
    resources?: Array<{ uri: string; name: string }>;
    contents?: Array<{ uri: string; text?: string }>;
    messages?: Array<{ role: string; content: { type: string; text: string } }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function applyMigrations() {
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
      client_name: "Tenancy Vitest Client",
      application_type: "native",
      redirect_uris: ["http://localhost:9999/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status, await regRes.clone().text()).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "tenancy_pkce_verifier_0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = await pkceChallenge(verifier);

  const authUrl = new URL("http://localhost:8787/api/auth/oauth2/authorize");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", client.client_id);
  authUrl.searchParams.set("redirect_uri", "http://localhost:9999/callback");
  authUrl.searchParams.set("scope", "openid profile email stockroom:read stockroom:write stockroom:admin");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", "tenancy-state");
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

beforeAll(async () => {
  await applyMigrations();
});

describe("Step 13 worker-side tenant isolation", () => {
  it("no tool input schema accepts org_id, orgId, user_id, or userId", async () => {
    const owner = await signUpUser({
      name: "Schema Owner",
      email: "schema-owner@tenancy.test",
      password: "Password123!",
    });

    const toolsRes = await mcpCall(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      owner.token,
    );
    expect(toolsRes.status).toBe(200);
    const tools = toolsRes.json.result?.tools ?? [];
    expect(tools.length).toBe(34);

    for (const tool of tools) {
      const propNames = Object.keys(tool.inputSchema?.properties ?? {});
      expect(propNames).not.toContain("org_id");
      expect(propNames).not.toContain("orgId");
      expect(propNames).not.toContain("user_id");
      expect(propNames).not.toContain("userId");
    }
  });

  it("refuses switching to a company the user does not belong to", async () => {
    const companyA = await signUpUser({
      name: "Alice A",
      email: "alice-switch@tenancy.test",
      password: "Password123!",
    });
    const companyB = await signUpUser({
      name: "Bob B",
      email: "bob-switch@tenancy.test",
      password: "Password123!",
    });

    const switchRes = await SELF.fetch("http://localhost:8787/api/company/select", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: companyA.cookie,
      },
      body: JSON.stringify({ orgId: companyB.orgId }),
    });
    expect(switchRes.status).toBe(403);
  });

  it("enforces invitation email match, immediate access revocation on removal, and demoted admin refusal", async () => {
    const adminA = await signUpUser({
      name: "Admin A",
      email: "admin-a@tenancy.test",
      password: "Password123!",
    });
    const colleague = await signUpUser({
      name: "Colleague",
      email: "colleague@tenancy.test",
      password: "Password123!",
    });
    const bystander = await signUpUser({
      name: "Bystander",
      email: "bystander@tenancy.test",
      password: "Password123!",
    });

    // Admin A invites colleague as admin
    const inviteRes = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "invite_member",
          arguments: { email: "colleague@tenancy.test", role: "admin" },
        },
      },
      adminA.token,
    );
    expect(inviteRes.json.result?.isError).not.toBe(true);
    const invitationId = inviteRes.json.result?.structuredContent
      ?.invitationId as string;
    expect(invitationId).toBeTruthy();

    // Bystander (wrong email) cannot accept colleague's invitation
    const wrongAccept = await SELF.fetch(
      "http://localhost:8787/invitations/accept",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: bystander.cookie,
        },
        body: JSON.stringify({ invitationId }),
      },
    );
    expect(wrongAccept.status).toBe(403);

    // Colleague accepts invitation and mints a token scoped to Company A
    const okAccept = await SELF.fetch(
      "http://localhost:8787/invitations/accept",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: colleague.cookie,
        },
        body: JSON.stringify({ invitationId }),
      },
    );
    expect(okAccept.status).toBe(200);

    const colleagueTokenForA = await mintOAuthAccessToken(colleague.cookie);

    // Colleague (currently admin) can list company members in Company A
    const listAsAdmin = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_company_members", arguments: {} },
      },
      colleagueTokenForA,
    );
    expect(listAsAdmin.json.result?.isError).not.toBe(true);

    // Demote colleague to member in D1: existing token must be refused on admin tools on the next call
    await env.DB.prepare(
      `UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?`,
    )
      .bind(adminA.orgId, colleague.userId)
      .run();

    const demotedCall = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "update_company_settings",
          arguments: { currency: "EUR" },
        },
      },
      colleagueTokenForA,
    );
    expect(demotedCall.status).toBe(403);
    expect(demotedCall.raw).toContain("admin role required");

    // Remove colleague via remove_member tool: existing valid token must be refused (403) on their very next call
    const removeRes = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "remove_member",
          arguments: { email: "colleague@tenancy.test" },
        },
      },
      adminA.token,
    );
    expect(removeRes.json.result?.isError).not.toBe(true);

    const afterRemoval = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "list_my_companies", arguments: {} },
      },
      colleagueTokenForA,
    );
    expect(afterRemoval.status).toBe(403);
  });

  it("scopes resources and prompts to the verified company", async () => {
    const companyA = await signUpUser({
      name: "Resource A",
      email: "res-a@tenancy.test",
      password: "Password123!",
    });

    const resRead = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri: "stockroom://company/profile" },
      },
      companyA.token,
    );
    expect(resRead.status).toBe(200);
    const profileText = resRead.json.result?.contents?.[0]?.text ?? "";
    expect(profileText).toContain(companyA.orgId);

    const promptRes = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "prompts/get",
        params: { name: "sales_briefing", arguments: { focus: "revenue" } },
      },
      companyA.token,
    );
    expect(promptRes.status).toBe(200);
    const promptText = promptRes.json.result?.messages?.[0]?.content?.text ?? "";
    expect(promptText).toContain(companyA.orgId);
  });
});
