# Step 04: Adding Authorization with Better Auth and D1

**Live `/mcp` URL:** `https://learn-mcp-step-04.ubaidkamal62.workers.dev/mcp`

## Purpose
Protect the remote MCP server with OAuth 2.1 using Better Auth and Cloudflare D1, so only signed-in users can connect, every user belongs to a company (tenant) with a role (`member` or `admin`), every note is isolated per company and user, and admin-only operations enforce server-side role checks on every request.

## What We Built & How
- **Dedicated Cloudflare resources (`wrangler.jsonc`):**
  - Created KV namespace `learn-mcp-step-04-notes` (`4c507479e9194c61aa96bd47cf685586`, bound as `NOTES`).
  - Created D1 database `learn-mcp-step-04-auth` (`5f58b01a-2eb1-48bd-84df-2ee9365a2e48`, bound as `DB`) for auth data only (users, sessions, organizations, members, OAuth clients/tokens/consents).
  - Uploaded `BETTER_AUTH_SECRET` as a Wrangler secret (local dev uses `.dev.vars`, git-ignored).
- **Better Auth + MCP + CIMD + Organization (`src/auth.ts`, `migrations/0001_better_auth.sql`):**
  - Configured `betterAuth` with `jwt()`, `organization()`, `mcp()` (`@better-auth/mcp`, acting as the OAuth 2.1 authorization server + RFC 9728 protected-resource metadata), and `cimd()` (`@better-auth/cimd`, `metadataProfile: "mcp-2026-07-28"`).
  - Kept Dynamic Client Registration (`allowDynamicClientRegistration: true`, `allowUnauthenticatedClientRegistration: true`) only as the spec fallback for older clients. **Client registration in practice:** ChatGPT uses CIMD (`https://chatgpt.com/oauth/client.json`), while Claude supports both CIMD and DCR depending on client surface.
  - Added `databaseHooks.user.create.after` and `session.create.before` to create a personal company (`admin` role) on a user's first sign-up and attach `activeOrganizationId`.
  - Embedded `org_id` in the JWT access token via `customAccessTokenClaims` (never trusting an `orgId` tool argument, and never freezing `role` in the token).
  - Generated `migrations/0001_better_auth.sql` and applied it to both local and remote D1.
- **CIMD Fetcher Security (`src/cimd-fetch.ts`):**
  - Implemented `fetchClientMetadataResource` for Cloudflare Workers: enforces `https:`, blocks RFC 6890 non-public IP literals (loopback, RFC 1918, link-local/metadata `169.254.169.254`), uses `redirect: "manual"` and refuses HTTP `301`, `302`, `303`, `307`, `308`, and allows `304 Not Modified` through for `If-None-Match` cache revalidation.
- **Login & Consent Pages (`src/pages.ts`):**
  - Served `/login` (sign-in / create-account UI) and `/consent` (OAuth approval UI forwarding `oauth_query` to `/api/auth/oauth2/consent`) so Claude and ChatGPT can complete the browser OAuth flow.
- **Protected `/mcp`, Per-User/Company Notes, and Admin Tool (`src/index.ts`):**
  - Wrapped `/mcp` with `requireMcpAuth`, verifying JWT signature, issuer, audience (`resource`), and expiry.
  - On every `/mcp` request, looks up the caller's current `role` in D1's `member` table for `(orgId, userId)` and passes `{ userId, orgId, role }` via `AsyncLocalStorage` into the module-level `createMcpHandler`.
  - Scoped all KV note keys (`list_notes`, `get_note`, `create_note`, `delete_note`, and `note://{id}` resources) to `org:<orgId>:user:<userId>:note:<noteId>`.
  - Added `list_company_members` tool, returning a 403-style error (`Forbidden (403)`) for non-admin members.

## How It Works
1. Unauthenticated `POST /mcp` returns `401` with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-04.ubaidkamal62.workers.dev/.well-known/oauth-protected-resource/mcp"`.
2. The MCP client discovers the authorization server at `https://learn-mcp-step-04.ubaidkamal62.workers.dev/api/auth`, registers via CIMD (or DCR fallback), and sends the user through `/login` and `/consent`.
3. Better Auth mints an audience-bound JWT access token containing `sub` (`userId`) and `org_id`.
4. Every `/mcp` request verifies the token, queries D1 `member` for the caller's live `role`, and executes tools/resources strictly within `org:<orgId>:user:<userId>:note:`.

## Test Results
- `npm run typecheck` (`wrangler types && tsc`): **Passed** (0 errors).
- `npm test` (`vitest run` in `test/server.spec.ts`): **4 passed / 4 total** (2.37s):
  1. `returns 401 with WWW-Authenticate discovery header when /mcp has no token` — passed (verified `401`, `WWW-Authenticate`, `/.well-known/oauth-protected-resource/mcp`, and `/.well-known/oauth-authorization-server/api/auth`).
  2. `isolates notes per user/company and enforces admin-only list_company_members` — passed (full OAuth PKCE flow for Alice `admin`, Bob in another org, and Charlie `member` in Alice's org; verified cross-user/cross-org isolation and 403 for member on `list_company_members`).
  3. `CIMD fetcher refuses 301/302/303/307/308 redirects, blocks private IPs, and allows 304` — passed.
  4. `login page preserves OAuth query parameters without HTML-escaping & into &amp;` — passed.
- **Bug fix applied:** `/login` originally HTML-escaped `url.search` into a `<script>` string literal (`escapeHtml(queryString)`), turning `&client_id=` into `&amp;client_id=`, which caused `/api/auth/oauth2/authorize` to fail with `client_id is required` after sign-in/sign-up. Fixed `renderLoginPage()` in `src/pages.ts` to read `window.location.search` directly in the browser and redeployed.
- **Live deployment check (`https://learn-mcp-step-04.ubaidkamal62.workers.dev`):**
  - `POST /mcp` without token → `401` with `WWW-Authenticate` header.
  - `GET /.well-known/oauth-protected-resource/mcp` → `200`.
  - `GET /.well-known/oauth-authorization-server/api/auth` → `200` (`cimd: true`, `dcr: true`).
- **End-to-end status:** Local tests and Cloudflare Workers deployment succeeded. Manual sign-in and tool verification in Claude and ChatGPT is pending your browser check.

## Manual Test Prompts
- **Claude prompt (different from ChatGPT):**
  1. Connect `https://learn-mcp-step-04.ubaidkamal62.workers.dev/mcp` in claude.ai / Claude Desktop, sign up/sign in, and click **Allow** on the consent screen.
  2. Run: `Create a note for Karachi Foods titled "Q1 distributor pricing" saying "Confirmed 10% volume tier for 50+ cartons" with category "pricing" and tag "q1", then call list_company_members to show my company role.`
- **ChatGPT prompt (different from Claude):**
  1. Connect `https://learn-mcp-step-04.ubaidkamal62.workers.dev/mcp` in ChatGPT (custom MCP server), sign in with the same account (or a second account to verify isolation), and approve consent.
  2. Run: `Save a note for Lahore Traders titled "Cold chain follow-up" saying "Schedule warehouse walkthrough next Wednesday" with category "follow-up" and tag "logistics", then list my notes.`

## Reflection
- **Learned:** How `@better-auth/mcp`, `@better-auth/cimd`, and `organization()` fit together on Cloudflare Workers + D1, and why `org_id` belongs in the verified token while `role` is checked against D1 on every request.
- **Hard:** Better Auth's `/api/auth/oauth2/consent` endpoint requires both the `Origin` header and the signed `oauth_query` string from the `/consent` redirect URL, which we caught by writing a full PKCE + consent integration test before deploying.
- **Next on my own:** Connect `https://learn-mcp-step-04.ubaidkamal62.workers.dev/mcp` in Claude and ChatGPT, save `claude.png` and `chatgpt.png` in `step-04-auth/`, record the project defence, and commit/tag `step-04-done` in GitHub Desktop.
