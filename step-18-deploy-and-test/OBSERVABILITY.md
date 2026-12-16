# Observability: where to look when something breaks

The Step 18 Worker turns on Workers Logs, Workers traces and structured audit logs in `cloudflare.config.ts`. Every tool call, queue send/consumer, Workflow run and database transaction can be followed from one request.

## Environments

- **Staging:** Worker `learn-mcp-step-18-staging` at `https://learn-mcp-step-18-staging.ubaid-stockroom.workers.dev` (D1 `learn-mcp-step-18-staging-auth`, KV `learn-mcp-step-18-staging-settings`, staging queues and Workflow).
- **Production:** Worker `learn-mcp-step-18` at `https://learn-mcp-step-18.ubaid-stockroom.workers.dev` (D1 `learn-mcp-step-18-auth`, KV `learn-mcp-step-18-settings`, production queues and Workflow).
- Both environments set `ENVIRONMENT` (`staging` or `production`) and their own queue/Workflow names; filter logs, traces and metrics by Worker and environment. They currently share the Step 17 Hyperdrive and Neon business database, so those shared-database signals need the `company` field or the request time to separate environments.

## Structured tool-call log

Every authenticated MCP request writes one JSON line from `src/security.ts` (`audit`):

```json
{
  "event": "mcp.audit",
  "company": "org:<orgId>",
  "user": "<userId>",
  "requestId": "<requestId>",
  "tool": "list_orders",
  "time": "2026-12-16T00:00:00.000Z",
  "durationMs": 42,
  "result": "completed",
  "errorType": "none",
  "traceId": "<32 hex chars when a trace is sampled>"
}
```

- **tool** is the MCP method (`tools/call`, `tools/list`, `resources/read`, …) or a known write/read tool name. Unknown or attacker-chosen names are recorded as `unknown_method`, never copied into the log.
- **result** and **errorType** are fixed labels such as `completed`/`none`, `rate_limited`/`rate_limited`, `scope_denied`/`insufficient_scope`, `confirmation_denied`/`confirmation_invalid`, `rpc_error`/`invalid_params`. Arguments, prompts, customer data, tokens, secrets and raw exception messages are never written to this line.
- **traceId** correlates the log with the Workers trace for the same request.

Search Workers Logs for `event = "mcp.audit"` and filter by `tool`, `result`, `errorType`, `company` or `traceId`.

## Spans

Custom spans are created through the helpers in `src/observability.ts` and wired to Cloudflare's tracing API in `src/worker-observability.ts`:

| Span name | Where | What it covers |
| --- | --- | --- |
| `db.client` | `src/db.ts` `withPgClient` | Opening a Postgres/Hyperdrive client and running the callback |
| `db.tenant_transaction` | `src/db.ts` `runInTenantTransaction` | One transaction with `set_config('app.tenant_id', …, true)`, commit/rollback |
| `db.tenant_route` | `src/tenant-router.ts` | Choosing the shared or enterprise Hyperdrive binding |
| `queue.publish` | queue sends in `src/index.ts` (`bulk_import_orders`), `src/event-methods.ts` and `src/event-delivery.ts` | Enqueueing a message; the span context is stored in the message's `trace` field |
| `queue.consume` | `src/order-imports.ts` and `src/event-delivery.ts` handlers | Processing a message or DLQ batch; linked to the producer trace context |
| `workflow.execute` | `src/report-workflow.ts` `run` | A durable sales report run, linked to the originating tool call's trace context |
| Task/workflow calls in `src/report-tasks.ts` and `src/index.ts` | `start_sales_report`, `get_report_status`, `approve_report`, `cancel_sales_report` | Workflow create, status, event send and terminate calls |

Span attributes use fixed metadata only (for example `db.system`, `db.operation`, `stockroom.rls.scope`, queue name, workflow/task operation). Exception names are sanitized to a short identifier and exception messages are replaced with `operation_failed`, so customer text never reaches a span.

**Linking background work.** A queue message or Workflow payload carries the trace context (validated by `TraceContextSchema`) from the request that started it. The consumer or Workflow run adds a span link with `messaging.link: "producer"` (or `stockroom.link.kind: "origin"`), so `bulk_import_orders`, event delivery and `start_sales_report` show the original tool call and the background work in one trace. Messages queued before Step 18 have no `trace` field and still process; they simply start a new trace.

## Traces and metrics in Cloudflare

- **Traces:** Cloudflare dashboard → Workers & Pages → `learn-mcp-step-18` (or `learn-mcp-step-18-staging`) → Observability / Traces, or `npx cf observability tail --worker learn-mcp-step-18 --profile <your-profile>` for live logs. Filter audit lines by `traceId` to open the matching trace.
- **Logs:** Workers Logs for `learn-mcp-step-18` and `learn-mcp-step-18-staging` (enabled with `logs.enabled`, `invocationLogs`, `persist`). Worker invocation logs include request outcome, CPU time and errors.
- **Metrics and analytics:** Workers metrics for requests, errors, CPU time and subrequests. Queue metrics show backlog, retries and DLQ messages; Workflow metrics show run outcomes. Query them with `npx cf o11y telemetry query --help` (the CLI version may name flags differently; check `--help`).
- **Local:** `npm run dev` shows Worker logs in the terminal. `npx cf observability tail --local` can stream local events if your CLI version supports it.

## Looking up a reported problem

1. Ask for the time, company and request ID (or user and approximate time). Never ask for tokens or full prompts.
2. Find the `mcp.audit` log line by `requestId`/`user`/`company`/`tool` and note its `result`, `errorType`, `durationMs` and `traceId`.
3. Open the trace by `traceId`. Check `db.tenant_route`, `db.client` and `db.tenant_transaction` for database time; if the wait is before the query runs, check Hyperdrive pooling or a sleeping Neon compute.
4. For background work, follow links from `queue.publish` to `queue.consume` or from the task start span to `workflow.execute`. Remember every background handler re-checks membership and role before acting; a `forbidden`/`authority_lost` outcome means the user was removed or demoted after the request started.
5. For a missing or failed tool call, confirm the model chose the right tool with `npm run evals` and the manual pass in `evals/`.

## Limits

- Logs and traces show metadata and outcomes, not customer content; debugging a bad answer needs the prompt from the client side (without secrets).
- Head sampling is 1 in `cloudflare.config.ts` for this teaching server so traces are visible; lower it in production if volume or cost matters.
- Retention follows your Cloudflare plan; logs and traces are not a permanent audit archive.
- Live logs, traces and metrics have not been manually inspected from this build session without a signed-in client call; follow the steps above after connecting to record your own screenshot.
