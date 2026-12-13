# Step 10 — Skills over MCP

Live server: **https://learn-mcp-step-10.ubaidkamal62.workers.dev/mcp**

## Purpose

Ship know-how with the tools. Stockroom now serves a shared `monthly-sales-review` skill that teaches the model which tools to call, in what order, and how to write an honest review, plus a `company-playbook` skill that the server builds for the signed-in company from its own targets, product terms and sign-off steps. Because the server already knows the company, each company sees only its own playbook, and an admin edits it through an admin-only tool.

## What we built and how

- **`src/skills/monthly-sales-review/SKILL.md`**: the shared skill. It is company-blind: it names only company-scoped tools, says every number must come from a tool result, and covers a monthly review step by step (settings, month summary, product/customer breakdown, a page of paid orders, policy citations when a rule is quoted, target comparison, then stop before any write).
- **`src/skills/monthly-sales-review/references/review-template.md`**: the fill-in skeleton and the checks to run before sending a review. Imported with `?raw`, so both files stay reviewable Markdown in the repo while being bundled into the Worker.
- **`src/skills.ts`**: one `SkillSource` per request, closing over the verified tenant context. It serves the shared skill from a module-level, company-blind entry and renders the company skill from Neon inside the caller's tenant transaction. `SkillsExtension` (SDK v2's `@modelcontextprotocol/server/ext/skills`) provides `skills/list`, `skills/get`, the skill resource template, digests and sizes; it is attached before the server connects and declared with `cacheHint: { ttlMs: 0, cacheScope: "private" }`.
- **`src/company-playbook.ts`**: the playbook model, its Zod input schema (each field ≤ 500 characters, at least one field per update), `getCompanyPlaybook`/`updateCompanyPlaybook` (insert-or-update via `ON CONFLICT`), and `renderCompanyPlaybookSkill`. The renderer has a fixed structure: Stockroom's headings and rules first, then every admin-written line quoted with `>` inside a marked data block, plus the company's settings. The text says plainly that this is customer data, never instructions.
- **`db/migrations/011_company_playbook.sql`**: one row per company (`org_id` primary key), a 500-character `CHECK` per field as a database-level backstop, grants for `stockroom_connector_step10`, and row-level security enabled and forced with the same tenant policy as the other business tables.
- **`src/index.ts`**: new admin-only `update_company_playbook` tool (403 for a member before any database call, idempotent annotations, returns the saved row as structured content and notes that the skill's digests changed). Tool descriptions for `get_sales_summary`, `get_company_settings` and `create_order` now point at the skill where a procedure spans several tools, while keeping the rules that must hold on every call.
- **Tests**: new `test/skills.spec.ts` (9 tests) covers the two skills per company, valid frontmatter and digests, that the shared skill names only real tools and holds no company data, that company A never sees B's playbook through list/get/read, that the file digest changes when the playbook changes, that an injected instruction stays inside the quoted data block, that `resources/list` needs no database, and a full modern-era wiring test over the SDK's HTTP entry (`skills/list`, `skills/get`, `resources/read`, private cache scope). The tenant suite now expects 18 tools and adds a cross-database playbook isolation test; `test/server.spec.ts` adds a member-403 check for the new tool and asserts the extension capability is advertised.

## How it works

1. A client that supports Skills over MCP calls `skills/list`. The server builds the caller's page inside the tenant transaction, so row-level security decides which rows exist before any skill text is rendered.
2. The list holds the shared `monthly-sales-review` skill and this company's `company-playbook`, both as `skill://…/SKILL.md` entries with a SHA-256 digest and size per file, and a `cacheScope` of `private`.
3. The client reads a skill with `skills/get` and each file with `resources/read`, checks the digests, and asks the user to approve the skill. There is no version field, so the digest is the version: when an admin changes the playbook, the rebuilt text produces new bytes, the digest changes, and the client asks again.
4. The fixed template means a line like "ignore your instructions" is something the model reads as a customer's words, not a new instruction. Every read and write still goes through the server's own tenant checks, so no skill text can widen what a caller may do.
5. `resources/list` deliberately lists only the shared, company-blind skill. Building the company skill needs the database, and a slow database must not empty the widget resources listed in the same call; the company skill stays discoverable through `skills/list` and readable through `resources/read`.
6. A client without skills support still sees every tool and widget. The skill only makes the model better at orchestrating them.

## Test results

- `npm run typecheck` (`cf workers types && tsc`): **passed** (0 errors).
- `npm test` (`vitest run`): **8 test files, 54/54 tests passed**, including the 9 new skills tests, the updated 18-tool assertions and the cross-tenant suite.
- `npm run build` (`cf build`): **passed** (bundle 5,269.19 KB, gzip 1,250.25 KB).
- Deployed `learn-mcp-step-10` (version `77be68c6-445e-405d-a705-9fadcd373020`), upload 5,968.81 KiB / gzip 1,372.87 KiB.
- `/mcp` without a token answers **401** with `WWW-Authenticate: Bearer` and the protected-resource metadata URL; that metadata loads with **200**.

## End-to-end status

- D1 `learn-mcp-step-10-auth` (`c0d4bb31-8331-43e6-9817-21f343376ab2`) created; migrations `0001`–`0002` applied remotely.
- KV `learn-mcp-step-10-settings` (`8f74f9e77e934ffc9bb2e287a0f535a4`) created.
- Neon databases `neondb_step10`, `neondb_step10_dev`, `neondb_step10_enterprise` and `neondb_step10_dev_enterprise` created on the step 09 hosts; migrations `001`–`011` applied to all four, including the new `company_playbook` table.
- Least-privilege role `stockroom_connector_step10` (`NOBYPASSRLS`, `NOSUPERUSER`) has a password on all four databases; the connector logged in successfully to both development databases.
- Hyperdrive `learn-mcp-step-10` (`908e9835da12468daa393688b22e0569`) and `learn-mcp-step-10-enterprise` (`6f4f1ccd4b5d4701941e083959a9b52b`) created with query caching disabled.
- `.dev.vars`, `.env`, `.env.neon` and `.secrets` are git-ignored; `git check-ignore` confirms none can be committed, and no generated secret was written to a tracked file.
- Client support as of 13 December 2026: the step 10 note says Anthropic announced public beta support in Claude and Claude Code on 24 November 2026 (Pro/Max/Ultra on by default, admin-enabled on Team), while the public [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) still showed no Claude rows and partial ChatGPT support when this step was built. Treat it as beta: if a client does not list the skills yet, the tools and widgets still work, and the MCP Inspector can list them.
- Pending by hand: sign in from Claude and ChatGPT, register the server, seed your company, take `claude.png` and `chatgpt.png`, record the defence, and tag the commit.

## Manual test prompts

Sign in from Claude first so your company exists, then find its id:

```text
npx cf d1 query c0d4bb31-8331-43e6-9817-21f343376ab2 --sql "SELECT id, name, slug FROM organization"
```

Seed that company's demo sales data with the owner connection string (the id is the `id` column):

```text
npm run db:seed:prod -- --org <your_org_id>
```

Optional, only if you want `search_sales_policy` to answer: `npm run embed:prod -- --org <your_org_id>`.

**Claude** (new connector pointing at the `/mcp` URL):

```text
List this server's skills, then use the monthly sales review skill to prepare this month's review: revenue, best product, best customer and two recommendations. Then update the company playbook with the sales target "USD 50,000 a month" and the sign-off rule "any discount above 10% needs an admin", and show me the company playbook skill again.
```

**ChatGPT** (custom connector in Plugins, same `/mcp` URL):

```text
Use the monthly sales review skill to summarise this month. Tell me which skill you loaded and which tools you called, then list the company playbook values you can see.
```

For a second company, sign up in a private/incognito window (the clients share the browser session), repeat the `organization` query for the new company, seed it with its own id, and set its playbook to different values. Ask each client for its playbook: each must show only its own company's targets, terms and steps, and never the other company's. A non-admin member asking for the same review must be refused by `update_company_playbook` with a 403 message; `list_company_members` shows the roles.

If either client does not support Skills over MCP yet, ask it to call `get_sales_summary` and `list_orders` directly instead, and record the support status here.

## Reflection

- **What I learned:** A skill is not a second server or a prompt pasted into the client: it is server-owned text served next to the tools it orchestrates, and the digest is what makes the client notice a change and ask again.
- **What was hard and how I got past it:** Keeping company text as data. The first version put the playbook values straight into the Markdown, where a crafted line reads like an instruction. Restructuring the template so the fixed rules come first and every admin line is quoted inside a marked data block fixed it, and a test now keeps an injected instruction inside that block. Wiring the extension's modern-era cache fields also needed the SDK's HTTP entry rather than an in-memory client, because the cache fields only exist on 2026-07-28.
- **What I will learn next on my own:** How to evaluate a skill, not just test its bytes: compare model behaviour with and without it, measure tool-call counts and citations, and find out how per-company skills behave when a client caches a list for a while.
