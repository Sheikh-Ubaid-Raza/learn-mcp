import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import migrationSql from "../migrations/0001_better_auth.sql?raw";
import { fetchClientMetadataResource } from "../src/cimd-fetch";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: {
    tools?: Array<{ name: string }>;
    resources?: Array<{ uri: string; name: string }>;
    contents?: Array<{ uri: string; text?: string }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function applyMigrations() {
  const statements = migrationSql
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await env.DB.prepare(stmt).run();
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

async function signUpAndGetToken(params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ token: string; userId: string; orgId: string; cookie: string }> {
  const signUpRes = await SELF.fetch("http://localhost:8787/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  expect(signUpRes.status, await signUpRes.clone().text()).toBe(200);
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };
  const cookie = extractCookies(signUpRes);

  const memberRow = await env.DB.prepare(
    `SELECT organizationId FROM member WHERE userId = ? LIMIT 1`,
  )
    .bind(signUpJson.user.id)
    .first<{ organizationId: string }>();
  expect(memberRow?.organizationId).toBeTruthy();

  const token = await mintOAuthAccessToken(cookie);
  return {
    token,
    userId: signUpJson.user.id,
    orgId: memberRow!.organizationId,
    cookie,
  };
}

async function mintOAuthAccessToken(cookie: string): Promise<string> {
  // Register a test client via Dynamic Client Registration (fallback)
  const regRes = await SELF.fetch("http://localhost:8787/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Vitest MCP Client",
      application_type: "native",
      redirect_uris: ["http://localhost:9999/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status, await regRes.clone().text()).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "vitest_pkce_verifier_0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = await pkceChallenge(verifier);

  const authUrl = new URL("http://localhost:8787/api/auth/oauth2/authorize");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", client.client_id);
  authUrl.searchParams.set("redirect_uri", "http://localhost:9999/callback");
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", "test-state");
  authUrl.searchParams.set("resource", "http://localhost:8787/mcp");

  const authRes = await SELF.fetch(authUrl.toString(), {
    headers: { cookie },
    redirect: "manual",
  });
  expect(authRes.status).toBe(302);
  let location = authRes.headers.get("location") ?? "";
  const extraCookies = extractCookies(authRes);
  const consentCookie = [cookie, extraCookies].filter(Boolean).join("; ");

  // If redirected to consent page, submit consent with the signed oauth_query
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
  expect(tokenJson.access_token).toBeTruthy();
  return tokenJson.access_token;
}

async function callMcp(
  token: string,
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const response = await SELF.fetch("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      host: "localhost:8787",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });

  expect(response.status, await response.clone().text()).toBe(200);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw.split("\n").find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`Expected SSE data line, got: ${raw}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }

  return (await response.json()) as JsonRpcResponse;
}

describe("learn-mcp-step-04", () => {
  beforeAll(async () => {
    await applyMigrations();
  });

  it("returns 401 with WWW-Authenticate discovery header when /mcp has no token", async () => {
    const res = await SELF.fetch("http://localhost:8787/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("resource_metadata=");

    const prmRes = await SELF.fetch(
      "http://localhost:8787/.well-known/oauth-protected-resource/mcp",
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe("http://localhost:8787/mcp");
    expect(prm.authorization_servers.length).toBeGreaterThan(0);

    const issuerUrl = new URL(prm.authorization_servers[0]);
    const issuerPath = issuerUrl.pathname.replace(/\/$/, "");
    const asRes = await SELF.fetch(
      `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerPath}`,
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      client_id_metadata_document_supported?: boolean;
      registration_endpoint?: string;
    };
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
    expect(asMeta.registration_endpoint).toBeTruthy();
  });

  it("isolates notes per user/company and enforces admin-only list_company_members", async () => {
    const alice = await signUpAndGetToken({
      name: "Alice Admin",
      email: "alice@stockroom.test",
      password: "Password123!",
    });
    const bob = await signUpAndGetToken({
      name: "Bob Other",
      email: "bob@otherco.test",
      password: "Password123!",
    });

    // Sign up Charlie, then move Charlie into Alice's company with role "member"
    const charlieSignUp = await SELF.fetch(
      "http://localhost:8787/api/auth/sign-up/email",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Charlie Member",
          email: "charlie@stockroom.test",
          password: "Password123!",
        }),
      },
    );
    expect(charlieSignUp.status).toBe(200);
    const charlieCookie = extractCookies(charlieSignUp);
    const charlieJson = (await charlieSignUp.json()) as { user: { id: string } };

    // Point Charlie's membership and active session to Alice's org with role "member"
    await env.DB.prepare(
      `UPDATE member SET organizationId = ?, role = 'member' WHERE userId = ?`,
    )
      .bind(alice.orgId, charlieJson.user.id)
      .run();
    await env.DB.prepare(
      `UPDATE session SET activeOrganizationId = ? WHERE userId = ?`,
    )
      .bind(alice.orgId, charlieJson.user.id)
      .run();

    const charlieToken = await mintOAuthAccessToken(charlieCookie);

    // Alice creates a note
    const created = await callMcp(alice.token, 1, "tools/call", {
      name: "create_note",
      arguments: {
        account: "Karachi Foods",
        title: "Private pricing deal",
        body: "Confidential 12% discount for Q1.",
        category: "pricing",
        tags: ["vip"],
      },
    });
    expect(created.result?.isError).not.toBe(true);
    const note = created.result?.structuredContent?.note as { id: string };

    // Bob (another company) cannot list or get Alice's note
    const bobList = await callMcp(bob.token, 2, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(bobList.result?.structuredContent?.returned).toBe(0);

    const bobGet = await callMcp(bob.token, 3, "tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(bobGet.result?.isError).toBe(true);

    // Charlie (same company, different user) also cannot read Alice's personal note
    const charlieGet = await callMcp(charlieToken, 4, "tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(charlieGet.result?.isError).toBe(true);

    // Alice (admin) can call list_company_members
    const aliceMembers = await callMcp(alice.token, 5, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(aliceMembers.result?.isError).not.toBe(true);
    const members = aliceMembers.result?.structuredContent?.members as Array<{
      email: string;
      role: string;
    }>;
    expect(members.map((m) => m.email)).toEqual([
      "alice@stockroom.test",
      "charlie@stockroom.test",
    ]);

    // Charlie (member) gets a 403-style error calling list_company_members
    const charlieMembers = await callMcp(charlieToken, 6, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(charlieMembers.result?.isError).toBe(true);
    expect(charlieMembers.result?.content?.[0]?.text).toContain("403");
  });

  it("CIMD fetcher refuses 301/302/303/307/308 redirects, blocks private IPs, and allows 304", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    for (const status of [301, 302, 303, 307, 308]) {
      fetchSpy.mockResolvedValueOnce(
        new Response(null, {
          status,
          headers: { location: "https://evil.example/client.json" },
        }),
      );
      await expect(
        fetchClientMetadataResource("https://chatgpt.com/oauth/client.json"),
      ).rejects.toThrow(`HTTP ${status}`);
    }

    // 304 Not Modified must pass through for If-None-Match cache revalidation
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const notModified = await fetchClientMetadataResource(
      "https://chatgpt.com/oauth/client.json",
      { headers: { "if-none-match": '"etag-1"' } },
    );
    expect(notModified.status).toBe(304);

    // Non-HTTPS and RFC 6890 special-use hosts are rejected before fetch
    await expect(
      fetchClientMetadataResource("http://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow("HTTPS");
    await expect(
      fetchClientMetadataResource("https://169.254.169.254/latest/meta-data"),
    ).rejects.toThrow("not public-routable");
    await expect(
      fetchClientMetadataResource("https://127.0.0.1/client.json"),
    ).rejects.toThrow("not public-routable");

    fetchSpy.mockRestore();
  });

  it("login page preserves OAuth query parameters without HTML-escaping & into &amp;", async () => {
    const res = await SELF.fetch(
      "http://localhost:8787/login?response_type=code&client_id=test_client&state=xyz",
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("window.location.search");
    expect(html).not.toContain("&amp;client_id");
  });
});
