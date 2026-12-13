# Step 11 — Per-User State with Durable Objects

Live server: **https://learn-mcp-step-11.ubaidkamal62.workers.dev/mcp**

## Purpose

Give each signed-in user a strongly consistent little store beside the stateless `/mcp` handler: a draft order that survives between messages, and an exact per-user write limit. Stockroom's reps build an order over several tool calls, and one customer's script once hammered the write tools, so the draft and the counter both need more certainty than Workers KV can give.

## What we built and how

- **`src/user-state.ts`**: a `UserState` Durable Object (SQLite-backed) holding the draft under one key and a fixed-window rate-limit counter under another. Draft changes and the rate-limit read-modify-write each run in `ctx.storage.transaction`, so two simultaneous calls cannot both read a stale count or overwrite each other's draft.
- **Draft model**: `AddToDraft` lets a user set the customer, order date and status and add 1–50 product lines; adding an existing product increases its line quantity (capped at 1000 units per line). `DraftView` reports the lines, units, expiry and what is still missing, so the model can explain exactly why a draft is not ready.
- **Four new tools**: `add_to_draft` (write), `view_draft` (read-only), `clear_draft` (destructive, idempotent) and `submit_draft` (idempotent write). `submit_draft` validates the draft, calls the existing `createOrder` inside the tenant transaction, and clears the draft only after the order is saved.
- **Idempotent submit**: each draft carries a stable `draftId`, and `submit_draft` passes `orderId = ord_<draftId>` into `createOrder`. A retry after a lost reply finds the order already saved (`loadExistingOrder`) and returns it instead of writing a second one. `createOrder` gained an optional `CreateOrderOptions.orderId`; ordinary `create_order` calls still generate a random id.
- **Rate limit**: 20 write calls per user per 60-second window. Every write tool calls `writeGuard()` first. A refusal returns a recoverable error naming the limit, the reset time, and that retrying sooner will not work; it also returns structured content (`error: "rate_limited"`, `limit`, `used`, `remaining`, `resetAt`, `retryAfterSeconds`).
- **Alarm**: each draft change sets an alarm for `updatedAt + 24h`. When it fires, `alarm()` deletes the draft if it is still untouched, or reschedules for the remaining time, so a draft left for a day disappears on its own.
- **Routing**: `getUserState()` builds the object name with the step 7 `tenantObjectName(caller)` helper (`org:<orgId>:user:<userId>`) from the verified token, never from tool input. The handler is reached through `ctx.exports.UserState` (passed into the request scope), so the object is not kept in a module variable.
- **`cloudflare.config.ts`**: adds `exports.durableObject({ storage: "sqlite" })` and the new D1, KV and Hyperdrive ids.

## How it works

1. The OAuth middleware verifies the token and `resolveTenantContext` returns the company, user, role and tier for this request.
2. The `/mcp` handler stays stateless: it stores only `{ tenant, userState }` in an `AsyncLocalStorage` scope for the life of the request.
3. `add_to_draft` takes the write guard, then calls this user's object by name. The object reads its draft from storage, merges the change in a transaction, writes it back and re-arms the clean-up alarm.
4. `view_draft` is a plain read of the same object, so it always sees the last committed draft.
5. `submit_draft` reads the draft, checks that a customer, an order date and at least one line are present, writes the order through the tenant router (shared or enterprise database) and only then deletes the draft. The derived order id makes the whole submit safe to retry.
6. The rate-limit counter lives in the same object. Because one object serves one name, calls for the same user are handled in turn; 25 truly simultaneous calls let exactly 20 through.
7. If the object is evicted while idle, its storage survives; its in-memory fields do not. The draft is always read from storage, never from a class field.

## Test results

- `npm run typecheck` (`cf workers types && tsc`): **passed** (0 errors).
- `npm test` (`vitest run`): **9 test files, 59/59 tests passed**, including the 4 new Durable Object tests: draft build/review/clear over several calls, refusal to submit an incomplete draft while keeping it, exactly 20 of 25 truly simultaneous write calls allowed (and a second user unaffected), and the same user kept apart in two companies.
- `npm run build` (`cf build`): **passed** (bundle 5,286.18 KB, gzip 1,254.59 KB).
- Deployed `learn-mcp-step-11` (version `a3072426-b697-4a07-89a0-a083dbf5940d`), upload 5,985.40 KiB / gzip 1,377.08 KiB.
- Durable Object export reconciled by the deploy: **Created `UserState`** (namespace `033263fce555456d8970cb63b5c4b960`, `use_sqlite: true`).
- `/mcp` without a token answers **401** with `WWW-Authenticate: Bearer` and the protected-resource metadata URL; that metadata loads with **200**.

## End-to-end status

- D1 `learn-mcp-step-11-auth` (`5438bd51-1dad-41fc-b324-73e14108219f`) created; migrations `0001`–`0002` applied remotely.
- KV `learn-mcp-step-11-settings` (`a8d832b0a1b3405781f3aafd82208112`) created.
- Neon databases `neondb_step11`, `neondb_step11_dev`, `neondb_step11_enterprise` and `neondb_step11_dev_enterprise` created on the step 10 hosts; migrations `001`–`011` applied to all four.
- Least-privilege role `stockroom_connector_step11` (`NOBYPASSRLS`, `NOSUPERUSER`) has a password on both hosts; the connector logged in successfully to both development databases.
- Hyperdrive `learn-mcp-step-11` (`9d7e99f2ef6e42cc82a9749cb43b4f79`) created with query caching disabled.
- **Hyperdrive free-plan limit:** the account already holds 10 configs (steps 6–11), which is the Workers Free cap. Step 11's enterprise database and role exist, but a dedicated enterprise config needs one free slot. Until then `HYPERDRIVE_ENTERPRISE` binds the same step-11 shared config, so an enterprise-tier company still reads step-11 data under the same per-company row-level security; it just is not on a separate database. After a graded step's Hyperdrive is deleted, create `learn-mcp-step-11-enterprise` against `neondb_step11_enterprise` with `stockroom_connector_step11`, set its id in `cloudflare.config.ts`, and redeploy.
- `.dev.vars`, `.env`, `.env.neon` and `.secrets` are git-ignored; `git check-ignore` confirms none can be committed, and no generated password or secret was written to a tracked file or printed.
- The production scripts now use `tsx --env-file=.env.neon` instead of `node --env-file ... --import tsx`, so they run on Linux/WSL as well as Windows.
- Pending by hand: sign in from Claude and ChatGPT so the company exists, seed it, take `claude.png` and `chatgpt.png`, record the defence, commit, tag and push.

## Manual test prompts

Sign in from Claude (or ChatGPT) once so your company exists, then read its `org_id` from the new D1 database:

```text
npx cf d1 query 5438bd51-1dad-41fc-b324-73e14108219f --sql "SELECT id, name, slug FROM organization"
```

Seed that company's demo sales data with the owner connection string (use the `id` column):

```text
npm run db:seed:prod -- --org <your_org_id>
```

Optional, only if you also want `search_sales_policy` to answer:

```text
npm run embed:prod -- --org <your_org_id>
```

**Claude** (build the draft over several messages, then submit):

```text
Add a draft order for customer cust_01 dated 2026-12-13 with 2 thermal paper rolls (prod_paper) and 1 receipt printer (prod_printer). Show me the draft. Then add 3 more paper rolls to the same draft and submit it.
```

**ChatGPT** (a different flow: view, add, keep as a draft, then clear):

```text
Show my draft order. Then add 1 barcode scanner (prod_scanner) for customer cust_02 dated 2026-12-13 and keep it as a draft. Show it to me, then clear the draft without submitting.
```

**Rate limit** (either client; 25 calls, more than one minute's allowance, because some clients run "parallel" calls one after another while the window refills):

```text
Call add_to_draft 25 times in quick succession, each adding one prod_paper to my draft. Keep going and show me the rate-limit error, the limit, and when I can try again.
```

For a second company, sign up in a private/incognito window (the clients share your browser session), repeat the `organization` query for the new company, seed it with its own id, then ask each client for its draft. Each user must see only their own draft, and the same person in two companies must get two different drafts.

## Practice questions

Not attempted yet; answer the fifteen in the README before opening its answers, then add the one-line result here (for example `Practice: 1 B, 2 D, 3 A, …`).

## Reflection

- **What I learned:** A Durable Object is the right home for state that must agree with itself, not for business records: the draft and the rate-limit counter live behind one verified name, while every saved order still belongs in Neon under row-level security.
- **What was hard and how I got past it:** Making `submit_draft` safe to retry. Clearing the draft first could lose the order, and clearing it last could duplicate the order on a retry. Deriving the order id from the draft's stable id and reading the existing order back fixed it, and the draft is only cleared after the write succeeds. The free-plan Hyperdrive cap also forced a documented enterprise fallback rather than a silent break.
- **What I will learn next on my own:** How the same per-user object should behave when work moves into Queues and Workflows in steps 12–14, especially re-checking a user's membership and role at run time, long after the request that started the work.
