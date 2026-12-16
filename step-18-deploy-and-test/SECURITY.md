# Stockroom Step 18 threat model

Review written before hardening; controls below were subsequently implemented and tested.

Assets: company sales, private policies/playbooks, membership and roles, OAuth tokens,
Worker/database credentials, approval authority, billing resources and audit integrity.
Callers: signed-in members/admins/owners, unauthenticated internet callers, malicious
tenants, compromised clients, writers of CSV/database text and delayed background jobs.
Entry points: OAuth/login/company selection, MCP tools/resources/prompts/skills,
widgets, Events callbacks/polling, Queue payloads, Durable Object RPC and Workflows.

| Priority | Risk | Required control / proof |
| --- | --- | --- |
| Critical | Other issuer/audience or expired token | Signature verification plus exact issuer/resource/expiry; negative OAuth tests |
| Critical | Cross-company guessed IDs, injected company name or cache key | Verified token context, parameterized SQL, RLS, company keys/private cache; inherited isolation tests |
| High | Read token invokes writes/admin tools | Exact per-tool scopes plus current database role; direct-call refusal tests |
| High | Destructive action / approval retry tampering | SDK HMAC codec, company/user/tool/arguments binding, five-minute expiry, typed confirmation and durable replay ledger |
| High | Removed/demoted person keeps background authority | Recheck membership and required role at consequential writes/sends/publication; removal and demotion tests |
| High | Imported text instructs model to write / widget XSS | Treat outputs as untrusted, React text rendering, permissions and sealed approval; injected-name test that attempts an unauthorized write |
| High | Raw exceptions/logs leak secrets | Fixed error messages and allowlisted audit fields; credential-canary tests |
| Medium | Oversized/malformed input and cost abuse | Strict bounded schemas, request byte cap, per-user request/write limits; refusal tests |
| High | Webhook SSRF / DNS rebinding | HTTPS owned-domain allowlist, public DNS checks, no redirects. Inherited IP-pinning gap remains; native delivery unverified |

Review scope includes all inherited tools, skills, widgets, tasks, events and background
handlers. No user bearer token may be forwarded downstream: database uses Hyperdrive,
Workers AI uses its binding, webhooks use their own subscription signing key.

## Implemented controls and attack tests

Validation on December 16, 2026 (revalidated in Step 18): typecheck passed; all **143 tests in 16 files**
passed in 123.57 seconds, with no unhandled errors reported; build passed.
The approved user execution environment resolved the initial npm/Git restrictions.
Final Git audit checked 1,223 Git-visible files with zero credential/private-file violations (see `NOTES.md`).

| Risk | Implementation | Test file / attack |
| --- | --- | --- |
| Token substitution | `requireMcpAuth` verifies JWKS signature/issuer/audience; `validTokenClaims` also requires exact issuer, this resource in the audience string/array and explicit expiry | `test/server.spec.ts`: correctly signed good control token, then wrong audience, issuer and expiry; `test/security.spec.ts`: missing expiry |
| Scope escalation | OAuth advertises read/write/admin; HTTP gate uses SDK `requireScopes` on every method. Read tools need `stockroom:read`, writes need `stockroom:write`, company administration needs `stockroom:admin`. Scopes do not grant roles | `test/security.spec.ts`: read-only write denied; admin token with demoted role denied; inherited worker isolation test rechecks D1 |
| Confirmation forgery | `confirmationCodec` uses SDK `createRequestStateCodec`, independent Worker HMAC key and 300-second TTL. Binding is exactly canonical `{orgId,userId,tool,args}`. No identity comes from tool input. Payload contains only a random nonce; the codec signs, does not encrypt | `test/security.spec.ts`: changed company/user/tool/arguments/MAC, missing state, expired state, decline, one-time replay, fallback and MRTR success |
| Replay/concurrent retry | D1 primary-key insert atomically consumes each approval before dispatch; a failed/uncertain call needs a new approval after checking whether it committed. Expired records are removed by a narrowly scoped scheduled service | `test/security.spec.ts`: same approval dispatches at most once |
| Cross-company access | Tenant token context, current D1 membership/role, company-scoped KV and DO keys, tenant router and transaction-local RLS; caller-dependent skills use private caching | `test/tenancy/*`, `test/rls.spec.ts`, `test/skills.spec.ts`, `test/events.spec.ts`: guessed IDs, RLS without filters, company cache keys, company-bound cursors |
| Stale background authority | Import handler rechecks each row; report helper rechecks every database operation; publishing checks requester membership and approver admin status; event DO checks both originator and recipient before each send | `test/order-imports.spec.ts`: removal, disallowed role and revocation between rows; `test/sales-reports.spec.ts`: removed/demoted approver; `test/company-events.spec.ts`: revoked subscriber |
| Injection/XSS | HTTP tool text is marked as untrusted; server instructions separate data from authorization; React renders strings as text, no HTML injection API. Model output cannot bypass scopes/confirmation | `test/server.spec.ts`: injected signup display name is read from real D1 data, attempted removal with read token is denied and member count unchanged; `test/security.spec.ts`: output marker. This is a deterministic authorization test, not proof of model immunity |
| Malformed/oversized input | Strict tool inputs, bounded strings/arrays/limits, actual ISO calendar dates, strict order lines, 1 MB streaming JSON cap, no raw SQL input | `test/security.spec.ts`: malformed/oversized JSON; inherited query/import validation tests |
| Credential leakage | Raw DB errors removed from Worker logs/results; fixed Workflow failure; audit fields allowlisted and tool names enumerated. Downstream credentials are Hyperdrive, AI binding and subscription webhook keys, never bearer passthrough | `test/security.spec.ts`: exception/argument canary absent from output/audit; `scripts/audit-git.mjs`: known credentials/private files/private keys across Git-visible files |
| Cost abuse | Persistent DO counters: 120 MCP POSTs/user/company/minute plus inherited 20 writes/minute. Subscription expiry/limits inherited | `test/security.spec.ts`: 120-call cap and company separation; `test/user-state.spec.ts`: 20 simultaneous writes |
| SSRF | Webhooks: owned-domain allowlist, public DNS checks and no redirects. CIMD: HTTPS, owned-domain allowlist, no private literals/custom ports/redirects and five-second timeout | `test/events.spec.ts` and `test/server.spec.ts`: URL/IP/signature/redirect refusal. DNS pinning remains unresolved |

`requireScopes` only compares granted scopes. Better Auth verifies token signatures;
D1 verifies current membership/role. None of these controls establish that a model
has correctly interpreted a human's intent. A malicious client with a suitably
privileged token can echo its own confirmation; the human must trust the client.

Destructive/irreversible tools covered: order creation/submission, draft clearing,
bulk import, member removal/invitation, report approval, policy/playbook/settings
replacement and `cancel_sales_report`. Each action's first call names its effect,
binds the submitted arguments and includes their fingerprint; no action runs.
Modern form-capable clients receive MRTR `input_required`; others receive a sealed
`confirmationToken` to return with `confirmation: CONFIRM`. The order widget has
its own explicit typed second-call approval. Editing the order discards its token.
Draft submission/clearing also bind the current Durable Object draft snapshot,
so changing a draft between calls invalidates the approval.
Native `tasks/cancel` is refused with instructions to use the confirmed tool,
because MRTR is not permitted on that protocol method. The inherited report-range
form is a bounded read-cost decision, separate from publication approval.

## Remaining limits and manual proof

- Webhook DNS is validated before fetch but the fetch resolution is not pinned.
  Do not extend the OpenAI/ChatGPT callback allowlist. This is not fully hardened
  arbitrary-domain webhook egress. CIMD likewise relies on ownership of its
  restricted domains and the Workers egress boundary; it is not a general URL proxy.
- Native client MRTR, scoped OAuth step-up, widgets and Events must be observed in
  Claude and ChatGPT. Synthetic transport tests cannot establish host support.
- The 120-call budget applies after authentication. Better Auth retains its own
  authentication limits; no claim of account-wide DDoS protection is made.
- D1 authority checks and Neon commits are separate systems, so a revocation can
  race a commit after the last check. Checks minimize that window; they are not a
  distributed transaction. The shared connector role's grants are inherited and
  broader than an ideal dedicated scheduled-service database role. Earlier-step
  resources/grants have not been changed to conceal this limitation.
- Audit output is structured Workers logs, not an immutable compliance archive.
  Log retention/export and any production alerting are operator decisions.
- Endpoint health checks do not prove authenticated cross-company behavior.
  Required manual evidence includes refusal, injected text, successful operation
  and cross-company isolation in both clients.

## Rotation and incident handling

Never paste credentials into chat or command arguments. Replace keys in ignored
`.secrets` using a local crypto script, update local `.dev.vars` consistently, and
deploy through the account-verifying setup script. Rotating `CONFIRMATION_SECRET`
invalidates all outstanding approvals. Rotating `BETTER_AUTH_SECRET` can invalidate
sessions/encrypted auth data; reconnect clients and follow Better Auth's supported
migration procedure. JWT signing keys are separate D1 JWKS records: use Better
Auth's key-rotation configuration and overlap window, then test old/new token
behavior; do not delete the auth database. Review refresh sessions after compromise.

Neon/Hyperdrive credentials are shared with earlier steps: coordinate any owner
or connector-password rotation and update the shared Hyperdrive through the
learner's terminal/dashboard; this step does not rotate those shared passwords.
Rotate a Workers AI token in the third-account dashboard and replace only its
ignored local value. Reconnect/resubscribe to replace compromised webhook keys.
Revoke any exposed credential immediately even if Git later removes the file.
No credential leak has been established; no historical secret was rotated here.

References read for this review: [MCP security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices),
[authorization security](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations),
[elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation),
[MRTR](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr).
Installed SDK 2.4.0 declarations were inspected for codec and scope behavior.
