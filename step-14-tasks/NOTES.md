Live MCP URL — https://learn-mcp-step-14.ubaid-stockroom.workers.dev/mcp

# Step 14 — Long-Running Work with Tasks

Stockroom can start a sales report, leave the original request, and come back for progress or the result. `generate_sales_report` starts the existing Cloudflare Workflow and returns its instance ID to clients that advertise the MCP Tasks extension. `start_sales_report`, `get_report_status`, and `approve_report` are available for the fallback flow.

## How it works

- `tasks/get` reads the tenant-scoped report and the Workflow state. The report ID and Workflow instance ID match. Waiting and progress live in durable storage, so polling works across requests. A published report is included in the completed task result.
- A report covering two or three calendar years pauses before reading report pages. The elicitation form shows the number of months and paid orders. Only the original requester can submit `tasks/update`. The first answer is stored before an event wakes `step.waitForEvent`. The Workflow re-checks membership after the event or at the next 30-second wait boundary. A declined or expired answer or removal from the company cancels the task.
- `tasks/cancel` checks the company and requires the requester or a company admin. A guarded database update prevents publication, and the handler terminates the Workflow instance. The same unknown-task error covers guessed IDs and IDs from another company.
- The manager approval from Step 13 still controls publication. The Workflow re-checks the approver's role and requester membership when it publishes. The `TaskStatus` MCP App widget polls the regular status tool and shows report stages and published totals.
- The server chooses the Tasks or fallback response from the capabilities on each MCP request. Anthropic lists background Tasks for new Claude chats on Pro, Max, and Ultra, with Team and Enterprise rolling out. Use a regular Claude chat for the native Task check. Use the fallback flow in ChatGPT and record the capabilities you observe. [Tasks specification](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks) · [Anthropic release notes](https://claude.com/changelog/background-mcp-tasks-come-to-claude-code-on-the-web) · [Extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix)

## Setup and verification

- Step 14 uses a second free Cloudflare account because Steps 04–13 fill the first account's ten D1 slots and are submitted for grading. The learner created the account and approved CLI authorization. The `second-account` CLI profile is bound to this folder. Each later step must activate this same profile in its own folder before creating resources. This follows the second-account option in the bootcamp guide. [Costs and cleanup](../docs/costs-and-cleanup.md#the-d1-database-limit)
- Created D1 `learn-mcp-step-14-auth` (`822e6d48-a8a5-4e91-a8a1-49fd4211aecc`), KV `learn-mcp-step-14-settings` (`def6459ead434f4c87802c96d6584035`), queues `learn-mcp-step-14-order-imports` and `learn-mcp-step-14-order-imports-dlq`, Workflow `learn-mcp-step-14-sales-report`, and a SQLite-backed `UserState` Durable Object. The second account's chosen Workers subdomain is `ubaid-stockroom.workers.dev`.
- Created Hyperdrive `learn-mcp-step-14-sales` (`f8249994bfba4d7e846e3937fb5c921e`) in the second account with query caching disabled. Both tenant bindings connect to the existing shared Neon database, as in Step 13. Applied `014_report_tasks.sql` to that database after verifying all 13 previous migrations were present. It adds three nullable report fields. Reused the existing connector role and credentials. This deployment retains the shared database routing from Step 13.
- Applied Better Auth migrations `0001` and `0002` locally and to the new remote D1 database. The remote migration list is empty. Generated the auth secret locally and deployed it from ignored `.secrets`. Local script credentials live in ignored `.env.neon`. The embedding script reads `CF_AUTH_PROFILE=second-account` so it uses the account matching `CLOUDFLARE_ACCOUNT_ID`.
- On December 16, 2026, `npm run typecheck` passed, `npm test` passed all 89 tests in 11 files, and `npm run build` passed. The main Worker bundle was 1,498.00 kB gzip. Deployment uploaded 1,612.91 KiB gzip and published version `9f0ddff6-d891-4dce-a1b7-9372f1f13881`, including the Workflow, Durable Object and both queue consumers.
- Live checks returned HTTP 401 with a Bearer discovery challenge at `/mcp`, HTTP 200 at `/login`, and HTTP 200 at `/.well-known/oauth-protected-resource`. Its advertised `/api/auth` issuer has HTTP 200 metadata at `/.well-known/oauth-authorization-server/api/auth`, with authorization and token endpoints on this Step 14 host. The submitted Step 13 `/mcp` still returned HTTP 401. `cf workflows list` confirms `GenerateSalesReport` is registered on `learn-mcp-step-14`.
- `git status` showed only Step 14 deliverables. `git check-ignore` confirmed that private environment files, deployment secrets, Hyperdrive request files and key-file patterns are ignored. The credential audit found zero known local credentials in Git-visible files.
- The local tests exercise tenant-scoped SQL, cross-company task access, cancellation and its publish fence, confirmation, requester removal, approval authority, and widget resource wiring. A live Workflow run, the host confirmation form and widget rendering, client signup, screenshots, and seeding remain to be checked.

## Manual checks after deployment

1. Add the live `/mcp` URL as a custom connector in Claude and as a custom MCP server in ChatGPT Plugins. Sign up and authorize the connector. For the second company, use an incognito window and a different email.
2. In the second Cloudflare account, open `learn-mcp-step-14-auth` in the D1 dashboard. Query the `organization` table and copy the `id` for each company.

   ```sql
   SELECT id, name, slug FROM organization ORDER BY name;
   ```

3. From the repo root, run the seed command for each company. The reports use paid orders from PostgreSQL. Run the optional embed command only to test the inherited policy search.

   ```powershell
   cd C:\mcp-apps\learn-mcp\step-14-tasks
   $orgId = 'paste-the-organization-id'
   npm run db:seed:prod -- --org $orgId
   npm run embed:prod -- --org $orgId
   ```

4. **Claude** — “Use `generate_sales_report` for 2025–2026. Show the confirmation form, then track the task and show the published report once I confirm the range and approve it.”

   If the first conversation is waiting on the task, use a second conversation under the same company owner to review it with `get_report_status` and publish with `approve_report`. Start another multi-year task, cancel it while it waits for the form, and verify the Workflow is terminated in the Cloudflare dashboard. Try the same task ID from the second company and check that it is refused.

5. **ChatGPT** — “Use `start_sales_report` for 2026 and poll `get_report_status`. When it awaits approval, show the totals and ask me whether to publish.”
6. Save `claude.png` and `chatgpt.png` with private details cropped. In GitHub Desktop, commit as `step-14: add MCP Tasks for sales reports`, create the `step-14-done` tag from **History**, and click **Push origin**. Update the bootcamp submission form after the live test.

## Reflection

- **Learned** — A stateless MCP server can follow a long job by storing ownership and decisions with the report and checking the same Workflow instance on each poll.
- **Hard** — PostgreSQL returned timestamps in a different format from MCP Tasks. Normalizing them to UTC ISO strings made the task response pass validation.
- **Next on my own** — I’ll compare how Claude and ChatGPT show a report that pauses for input and capture what each client actually supports.
