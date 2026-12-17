import { ProtocolError, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { QueryExecutor, QueryResultRow } from "./db";
import { formatReportStatusText, getReportStatus, SALES_REPORT_WORKFLOW_NAME, type SalesReportParams } from "./sales-reports";
import { isAdminRole, resolveTenantContext, type TenantContext } from "./tenant";
import { withSpan } from "./observability";
import { requireBackgroundPlan } from "./billing";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const REPORT_CONFIRMATION_EVENT = "report-range-confirmation";
export const REPORT_CONFIRMATION_STEP = "confirming-report-range";
const CONFIRMATION_KEY = "confirm-report-range";
const CANCELLED_STEP = "task-cancelled";
const POLL_MS = 3_000;

const TaskId = z.uuid();
const TaskInput = z.object({ taskId: TaskId });
const Confirmation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), content: z.object({ confirmed: z.boolean() }) }),
  z.object({ action: z.enum(["decline", "cancel"]) }),
]);
const TaskClientEnvelope = z.object({
  "io.modelcontextprotocol/protocolVersion": z.literal("2026-07-28"),
  "io.modelcontextprotocol/clientCapabilities": z.object({
    extensions: z.record(z.string(), z.unknown()),
  }),
});
const Complete = z.object({ resultType: z.literal("complete") });
const TaskStatus = Complete.extend({
  taskId: TaskId,
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
  statusMessage: z.string(),
  createdAt: z.iso.datetime(),
  lastUpdatedAt: z.iso.datetime(),
  ttlMs: z.null(),
  pollIntervalMs: z.number().int().positive(),
  inputRequests: z.record(z.string(), z.unknown()).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
const TaskHandle = TaskStatus.omit({
  resultType: true, inputRequests: true, result: true, error: true,
}).extend({ resultType: z.literal("task"), status: z.literal("working") });

export function reportTaskHandle(taskId: string, now: string) {
  return TaskHandle.parse({
    resultType: "task", taskId, status: "working", statusMessage: "Report queued.",
    createdAt: now, lastUpdatedAt: now, ttlMs: null, pollIntervalMs: POLL_MS,
  });
}

export function supportsTasks(ctx: ServerContext): boolean {
  const parsed = TaskClientEnvelope.safeParse(ctx.mcpReq.envelope);
  return parsed.success &&
    Object.hasOwn(parsed.data["io.modelcontextprotocol/clientCapabilities"].extensions, TASKS_EXTENSION);
}

export async function prepareReportConfirmation(
  db: QueryExecutor, orgId: string, taskId: string, orders: number,
): Promise<void> {
  await db.query(
    `UPDATE sales_reports SET current_step = $3, task_order_count = $4, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
    [orgId, taskId, REPORT_CONFIRMATION_STEP, orders],
  );
}

export async function readReportConfirmation(
  db: QueryExecutor, orgId: string, taskId: string,
): Promise<boolean | null> {
  const result = await db.query<{ task_confirmation: boolean | null }>(
    `SELECT task_confirmation FROM sales_reports
     WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
    [orgId, taskId],
  );
  return result.rows[0]?.task_confirmation ?? null;
}

type WithDb = <T>(fn: (db: QueryExecutor) => Promise<T>) => Promise<T>;
type TaskInstance = {
  status(): Promise<{ status: string }>;
  terminate(): Promise<void>;
  sendEvent(event: { type: string; payload: Record<string, never> }): Promise<void>;
};
type TaskWorkflow = { get(id: string): Promise<TaskInstance> };

interface TaskRow extends QueryResultRow {
  created_by: string;
  task_first_year: number;
  task_order_count: number | null;
  task_confirmation: boolean | null;
}

function unknownTask(): ProtocolError {
  return new ProtocolError(-32602, "Task not found.");
}

function requireTasks(ctx: Parameters<typeof supportsTasks>[0]): void {
  if (!supportsTasks(ctx)) {
    throw new ProtocolError(-32021, "Missing required client capability", {
      requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
    });
  }
}

export async function checkConfirmationAuthority(
  db: D1Database,
  params: Pick<SalesReportParams, "orgId" | "userId" | "requestId">,
): Promise<boolean> {
  const result = await resolveTenantContext(
    db, { sub: params.userId, org_id: params.orgId }, params.requestId,
  );
  return result.ok;
}

export function reportTasks(
  caller: TenantContext, withDb: WithDb, workflow: TaskWorkflow, authDb: D1Database,
  workflowName = SALES_REPORT_WORKFLOW_NAME,
) {
  const isAdmin = isAdminRole(caller.role);

  async function lookup(taskId: string, ownerOnly = false) {
    return withDb(async (db) => {
      const rows = await db.query<TaskRow>(
        `SELECT created_by, task_first_year, task_order_count, task_confirmation
         FROM sales_reports WHERE org_id = $1 AND report_id = $2
           AND task_first_year IS NOT NULL AND (created_by = $3 OR $4::boolean)`,
        [caller.orgId, taskId, caller.userId, isAdmin && !ownerOnly],
      );
      const row = rows.rows[0];
      if (!row) throw unknownTask();
      const result = await getReportStatus(db, caller.orgId, caller.userId, isAdmin, taskId);
      const report = result.reports[0];
      if (!report) throw unknownTask();
      return { row, report };
    });
  }

  async function get(taskId: string, rechecked = false): Promise<z.infer<typeof TaskStatus>> {
    const { row, report } = await lookup(taskId);
    const state = {
      resultType: "complete" as const,
      taskId,
      createdAt: new Date(report.createdAt).toISOString(),
      lastUpdatedAt: new Date(report.updatedAt).toISOString(),
      ttlMs: null,
      pollIntervalMs: POLL_MS,
    };
    if (report.status === "published" && report.summary) {
      return TaskStatus.parse({
        ...state, status: "completed", statusMessage: "Report published.",
        result: {
          content: [{ type: "text", text: formatReportStatusText({ orgId: caller.orgId, reports: [report] }) }],
          structuredContent: { reportId: taskId, reports: [report] },
        },
      });
    }
    if (report.status === "refused") {
      return TaskStatus.parse({ ...state, status: "cancelled", statusMessage: report.refusalReason ?? "Report cancelled." });
    }
    const failure = () => {
      const message = "The report Workflow ended without a published result.";
      return TaskStatus.parse({ ...state, status: "failed", statusMessage: message, error: { code: -32603, message } });
    };
    if (report.status === "failed") return failure();
    const instance = await withSpan(
      "workflow.get",
      {
        "workflow.name": workflowName,
        "workflow.operation": "task_get",
      },
      () => workflow.get(taskId),
    );
    const { status } = await withSpan(
      "workflow.status",
      {
        "workflow.name": workflowName,
        "workflow.operation": "task_status",
      },
      () => instance.status(),
    );
    // A poll can read the row just before the Workflow commits a terminal result.
    if (status === "complete" && !rechecked) return get(taskId, true);
    if (status === "terminated") {
      return TaskStatus.parse({ ...state, status: "cancelled", statusMessage: "Report Workflow terminated." });
    }
    if (status === "errored" || status === "complete") return failure();
    if (report.currentStep === REPORT_CONFIRMATION_STEP && row.task_confirmation === null &&
        row.created_by === caller.userId) {
      const message = `Generate a report for ${row.task_first_year}–${report.year}, covering ${(report.year - row.task_first_year + 1) * 12} months and ${row.task_order_count ?? 0} paid orders?`;
      return TaskStatus.parse({
        ...state, status: "input_required", statusMessage: message,
        inputRequests: {
          [CONFIRMATION_KEY]: {
            method: "elicitation/create",
            params: {
              mode: "form", message,
              requestedSchema: {
                type: "object",
                properties: { confirmed: { type: "boolean", title: "Confirm this report" } },
                required: ["confirmed"],
              },
            },
          },
        },
      });
    }
    const messages: Record<string, string> = {
      queued: "Report queued.", starting: "Counting paid orders.",
      "reading-orders": "Reading paid orders in pages.", "merging-report": "Computing sales totals.",
      [REPORT_CONFIRMATION_STEP]: row.task_confirmation === null
        ? "Waiting for the requester to confirm the report range."
        : "Confirmation received. Resuming report.",
      waiting_for_approval: "Report prepared. A company owner or admin can review it and call approve_report.",
    };
    return TaskStatus.parse({
      ...state, status: "working", statusMessage: messages[report.currentStep ?? ""] ?? "Report is running.",
    });
  }

  async function update(taskId: string, inputResponses: Record<string, unknown>) {
    const { report } = await lookup(taskId, true);
    if (report.currentStep !== REPORT_CONFIRMATION_STEP || !Object.hasOwn(inputResponses, CONFIRMATION_KEY)) return;
    const parsed = Confirmation.safeParse(inputResponses[CONFIRMATION_KEY]);
    if (!parsed.success) throw new ProtocolError(-32602, "Invalid report confirmation.");
    if (!(await checkConfirmationAuthority(authDb, caller))) throw unknownTask();
    await withDb((db) => requireBackgroundPlan(db, caller.orgId));
    const confirmed = parsed.data.action === "accept" && parsed.data.content.confirmed;
    const saved = await withDb((db) => db.query(
      `UPDATE sales_reports SET task_confirmation = COALESCE(task_confirmation, $4), updated_at = now()
       WHERE org_id = $1 AND report_id = $2 AND created_by = $3
         AND status = 'running' AND current_step = $5 RETURNING report_id`,
      [caller.orgId, taskId, caller.userId, confirmed, REPORT_CONFIRMATION_STEP],
    ));
    if (saved.rows.length > 0) {
      // The row is the durable answer. A retry can wake the Workflow again,
      // but cannot replace the first answer.
      const instance = await withSpan(
        "workflow.get",
        {
          "workflow.name": workflowName,
          "workflow.operation": "task_update",
        },
        () => workflow.get(taskId),
      );
      await withSpan(
        "workflow.send_event",
        {
          "workflow.name": workflowName,
          "workflow.operation": "send_event",
          "stockroom.workflow.event": REPORT_CONFIRMATION_EVENT,
        },
        () => instance.sendEvent({ type: REPORT_CONFIRMATION_EVENT, payload: {} }),
      );
    }
  }

  async function cancel(taskId: string) {
    const { report } = await lookup(taskId);
    if (report.currentStep !== CANCELLED_STEP) {
      const cancelled = await withDb((db) => db.query(
        `UPDATE sales_reports SET status = 'refused', current_step = $3,
           refusal_reason = 'Cancelled by the requester.', finished_at = now(), updated_at = now()
         WHERE org_id = $1 AND report_id = $2
           AND status IN ('queued', 'running', 'waiting_for_approval') RETURNING report_id`,
        [caller.orgId, taskId, CANCELLED_STEP],
      ));
      if (cancelled.rows.length === 0) return;
    }
    // The database write fences publishing even if termination is delayed or retried.
    const instance = await withSpan(
      "workflow.get",
      {
        "workflow.name": workflowName,
        "workflow.operation": "task_cancel",
      },
      () => workflow.get(taskId),
    );
    const { status } = await withSpan(
      "workflow.status",
      {
        "workflow.name": workflowName,
        "workflow.operation": "task_status",
      },
      () => instance.status(),
    );
    if (!["terminated", "complete", "errored"].includes(status)) {
      await withSpan(
        "workflow.terminate",
        {
          "workflow.name": workflowName,
          "workflow.operation": "terminate",
        },
        () => instance.terminate(),
      );
    }
  }

  return { get, update, cancel };
}

export function registerReportTaskMethods(server: McpServer, tasks: ReturnType<typeof reportTasks>) {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });
  server.server.setRequestHandler("tasks/get", { params: TaskInput, result: TaskStatus }, async ({ taskId }, ctx) => {
    requireTasks(ctx);
    return tasks.get(taskId);
  });
  server.server.setRequestHandler("tasks/update", { params: TaskInput, result: Complete }, async ({ taskId }, ctx) => {
    requireTasks(ctx);
    if (!ctx.mcpReq.inputResponses) throw new ProtocolError(-32602, "Missing task input responses.");
    await tasks.update(taskId, ctx.mcpReq.inputResponses);
    return { resultType: "complete" } as const;
  });
  server.server.setRequestHandler("tasks/cancel", { params: TaskInput, result: Complete }, async ({ taskId }, ctx) => {
    requireTasks(ctx);
    await tasks.cancel(taskId);
    return { resultType: "complete" } as const;
  });
}

export async function reportConfirmationDecision(callbacks: {
  wait: (attempt: number) => Promise<void>;
  check: (attempt: number) => Promise<{ member: boolean; confirmed: boolean | null }>;
}): Promise<string | null> {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    await callbacks.wait(attempt);
    const { member, confirmed } = await callbacks.check(attempt);
    if (!member) return "The requester is no longer a company member. Report cancelled.";
    if (confirmed === false) return "The requester declined the report.";
    if (confirmed === true) return null;
  }
  return "Confirmation expired after 15 minutes. Start a new report to try again.";
}
