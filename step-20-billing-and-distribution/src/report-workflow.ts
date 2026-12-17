import { BillingRefused } from "./billing";
import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { QueryExecutor } from "./db";
import {
  MAX_REPORT_PAGES,
  withReportEntitlement,
  REPORT_PAGE_SIZE,
  SALES_REPORT_APPROVAL_EVENT,
  SALES_REPORT_APPROVAL_TIMEOUT,
  salesReportWorkflowName,
  checkPublishAuthority,
  countReportOrders,
  markReportCurrentStep,
  markReportFailedWithoutTenant,
  markReportRefused,
  markReportRefusedWithoutTenant,
  markReportRunning,
  mergeReportPages,
  parseReportApprovalPayload,
  publishReportRow,
  readReportPage,
  saveReportSummary,
  type ReportApprovalPayload,
  type ReportPageResult,
  type SalesReportParams,
} from "./sales-reports";
import {
  REPORT_CONFIRMATION_EVENT,
  checkConfirmationAuthority,
  prepareReportConfirmation,
  readReportConfirmation,
  reportConfirmationDecision,
} from "./report-tasks";
import { resolveTenantContext, type TenantContext } from "./tenant";
import { routeTenantDb } from "./tenant-router";
import { withLinkedSpan } from "./observability";

/**
 * Durable execution means the Workflow can be replayed from the beginning after
 * a crash or redeploy. Code outside `step.do` runs again; a finished step's
 * saved result is returned instead of running its callback again. So:
 * - Names are fixed (page names include their number, not a timestamp).
 * - Each step returns a small, serializable value.
 * - Every write is an idempotent upsert or a guarded update.
 * - Time is read inside a step and saved, never between steps.
 */
const STEP_CONFIG = {
  retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

const RESOLVE_CONFIG = {
  retries: { limit: 2, delay: "2 seconds" },
  timeout: "1 minute",
} as const;

export class GenerateSalesReport extends WorkflowEntrypoint<
  Env,
  SalesReportParams
> {
  private async withTenantDb<T>(
    tenant: TenantContext,
    fn: (db: QueryExecutor) => Promise<T>,
  ): Promise<T> {
    // Each durable step rechecks authority; a saved tenant object is not a credential.
    const current = await resolveTenantContext(this.env.DB, { sub: tenant.userId, org_id: tenant.orgId }, tenant.requestId);
    if (!current.ok) throw new Error("Report requester authority revoked.");
    return routeTenantDb(
      this.env as unknown as Record<string, unknown>,
      current.context,
      (db) => withReportEntitlement(db, tenant.orgId, () => fn(db)),
    );
  }

  async run(
    event: Readonly<WorkflowEvent<SalesReportParams>>,
    step: WorkflowStep,
  ): Promise<unknown> {
    // The Workflow runs in its own invocation, so link its spans to the tool
    // call that created it using the trace context stored with the params.
    return withLinkedSpan(
      "workflow.execute",
      {
        "workflow.name": salesReportWorkflowName(this.env),
        "workflow.operation": "execute",
        "stockroom.workflow.kind": "sales-report",
      },
      [event.payload.trace],
      () => this.execute(event, step),
    );
  }

  private async execute(
    event: Readonly<WorkflowEvent<SalesReportParams>>,
    step: WorkflowStep,
  ): Promise<unknown> {
    const params = event.payload;
    const reportId = params.reportId;
    const orgId = params.orgId;

    try {
      // The starter may have been removed since the tool accepted the request.
      // Re-check membership before doing any work, on every run.
      const resolved = await step.do(
        "resolve-tenant",
        RESOLVE_CONFIG,
        async () => {
          const result = await resolveTenantContext(
            this.env.DB,
            { sub: params.userId, org_id: params.orgId },
            params.requestId,
          );
          if (!result.ok) {
            return { ok: false as const, reason: result.message };
          }
          return { ok: true as const, context: result.context };
        },
      );

      if (!resolved.ok) {
        await step.do("mark-refused", RESOLVE_CONFIG, async () => {
          await markReportRefusedWithoutTenant(
            this.env,
            orgId,
            reportId,
            `${resolved.reason} The report was not built.`,
          );
          return { refused: true };
        });
        return { reportId, status: "refused" };
      }

      const tenant: TenantContext = resolved.context;

      await step.do("mark-running", STEP_CONFIG, async () => {
        await this.withTenantDb(tenant, (db) =>
          markReportRunning(db, orgId, reportId, "starting"),
        );
        return { running: true };
      });

      // Count first so the number of page steps is known and saved. The count
      // and every page use the same snapshot cutoff, so a retry sees the same
      // orders even if new ones arrive while the report runs.
      const counts = await step.do("count-orders", STEP_CONFIG, async () =>
        this.withTenantDb(tenant, (db) =>
          countReportOrders(db, orgId, params.year, params.requestedAt, params.firstYear),
        ),
      );

      const pageCount = Math.ceil(counts.orders / REPORT_PAGE_SIZE);
      if (pageCount > MAX_REPORT_PAGES) {
        throw new Error(
          `This range has ${counts.orders} paid orders, more than one report can page through (${MAX_REPORT_PAGES * REPORT_PAGE_SIZE}). Request a shorter range.`,
        );
      }

      if (params.firstYear !== undefined && params.firstYear < params.year) {
        await step.do("request-range-confirmation", STEP_CONFIG, async () => {
          await this.withTenantDb(tenant, (db) => prepareReportConfirmation(db, orgId, reportId, counts.orders));
        });
        const refusal = await reportConfirmationDecision({
          wait: async (attempt) => {
            try {
              await step.waitForEvent(`await-range-confirmation-${attempt}`, {
                type: REPORT_CONFIRMATION_EVENT,
                timeout: "30 seconds",
              });
            } catch {
              // Check membership and the durable answer even if no event arrived.
            }
          },
          check: (attempt) => step.do(`check-range-confirmation-${attempt}`, RESOLVE_CONFIG, async () => {
            const member = await checkConfirmationAuthority(this.env.DB, params);
            const confirmed = member
              ? await this.withTenantDb(tenant, (db) => readReportConfirmation(db, orgId, reportId))
              : null;
            return { member, confirmed };
          }),
        });
        if (refusal) {
          await step.do("refuse-unconfirmed-report", STEP_CONFIG, () =>
            markReportRefusedWithoutTenant(this.env, orgId, reportId, refusal),
          );
          return { reportId, status: "refused" };
        }
      }

      await step.do("mark-reading", STEP_CONFIG, async () => {
        await this.withTenantDb(tenant, (db) =>
          markReportCurrentStep(db, orgId, reportId, "reading-orders"),
        );
        return { pageCount };
      });

      const pages: ReportPageResult[] = [];
      for (let page = 0; page < pageCount; page += 1) {
        const result = await step.do(
          `read-orders-page-${page + 1}`,
          STEP_CONFIG,
          async () =>
            this.withTenantDb(tenant, (db) =>
              readReportPage(
                db,
                orgId,
                params.year,
                params.requestedAt,
                page,
                REPORT_PAGE_SIZE,
                params.firstYear,
              ),
            ),
        );
        pages.push(result);
      }

      await step.do("mark-merging-report", STEP_CONFIG, () =>
        this.withTenantDb(tenant, (db) => markReportCurrentStep(db, orgId, reportId, "merging-report")),
      );
      const summary = await step.do("merge-report", STEP_CONFIG, async () =>
        mergeReportPages({
          reportId,
          year: params.year,
          firstYear: params.firstYear,
          currency: counts.currency,
          snapshotAt: params.requestedAt,
          pages,
        }),
      );

      const saved = await step.do("save-report", STEP_CONFIG, async () => {
        if (!(await checkConfirmationAuthority(this.env.DB, params))) {
          await markReportRefusedWithoutTenant(
            this.env, orgId, reportId, "The requester is no longer a company member. Report cancelled.",
          );
          return false;
        }
        await this.withTenantDb(tenant, (db) =>
          saveReportSummary(db, orgId, reportId, params.userId, summary),
        );
        return true;
      });
      if (!saved) return { reportId, status: "refused" };

      // A short durable pause, so the saved report is visible before the run
      // starts waiting. In a longer job this could be step.sleepUntil() for a
      // scheduled review window.
      await step.sleep("settle-before-approval", "2 seconds");

      let approval: ReportApprovalPayload | null = null;
      try {
        // The generic only types the saved result; the payload is untrusted
        // until parseReportApprovalPayload validates it below.
        const event = await step.waitForEvent<ReportApprovalPayload>(
          "await-approval",
          {
            type: SALES_REPORT_APPROVAL_EVENT,
            timeout: SALES_REPORT_APPROVAL_TIMEOUT,
          },
        );
        approval = parseReportApprovalPayload(event.payload);
      } catch {
        await step.do("mark-expired", STEP_CONFIG, async () => {
          await this.withTenantDb(tenant, (db) =>
            markReportRefused(
              db,
              orgId,
              reportId,
              `No manager approved the report within ${SALES_REPORT_APPROVAL_TIMEOUT}, so it was not published. Start a new report to try again.`,
              "expired",
            ),
          );
          return { expired: true };
        });
        return { reportId, status: "refused" };
      }

      const decision = approval;
      if (!decision) {
        await step.do("mark-invalid-approval", STEP_CONFIG, async () => {
          await this.withTenantDb(tenant, (db) =>
            markReportRefused(
              db,
              orgId,
              reportId,
              "The approval event was not valid, so the report was not published. Start a new report to try again.",
            ),
          );
          return { refused: true };
        });
        return { reportId, status: "refused" };
      }

      if (!decision.approved) {
        const note = decision.note;
        await step.do("mark-declined", STEP_CONFIG, async () => {
          await this.withTenantDb(tenant, (db) =>
            markReportRefused(
              db,
              orgId,
              reportId,
              note
                ? `The manager declined the report: ${note}`
                : "The manager declined the report.",
              "declined",
            ),
          );
          return { declined: true };
        });
        return { reportId, status: "refused" };
      }

      const outcome = await step.do("publish-report", STEP_CONFIG, async () => {
        // Authority at the moment of the consequential action: both the
        // approver's admin right and the starter's membership may have changed
        // while the run waited for approval.
        const authority = await checkPublishAuthority(this.env.DB, {
          orgId,
          approverId: decision.approverId,
          starterId: params.userId,
          requestId: params.requestId,
        });
        if (!authority.ok) {
          await markReportRefusedWithoutTenant(
            this.env,
            orgId,
            reportId,
            authority.reason,
          );
          return { published: false, reason: authority.reason };
        }

        const result = await this.withTenantDb(tenant, (db) =>
          publishReportRow(
            db,
            orgId,
            reportId,
            decision.approverId,
            decision.note ?? null,
          ),
        );

        if (result === "published") {
          return { published: true };
        }
        if (result === "already_published") {
          // The first attempt committed but its saved result was lost; the
          // guarded update makes the retry see the same published report.
          return { published: true };
        }
        return {
          published: false,
          reason:
            "The report was no longer waiting for approval, so the approval event was ignored.",
        };
      });

      return {
        reportId,
        status: outcome.published ? "published" : "refused",
      };
    } catch (err) {
      if (err instanceof BillingRefused) {
        await step.do("mark-billing-refused", STEP_CONFIG, async () => {
          await markReportRefusedWithoutTenant(this.env, orgId, reportId, err.message);
          return { refused: true };
        });
        return { reportId, status: "refused" };
      }
      const reason = "Report failed. Start a new report to try again; contact the operator with the report ID.";
      await step
        .do("mark-failed", STEP_CONFIG, async () => {
          await markReportFailedWithoutTenant(
            this.env,
            orgId,
            reportId,
            reason,
          );
          return { failed: true };
        })
        .catch(() => undefined);
      throw new Error("Report execution failed.");
    }
  }
}
