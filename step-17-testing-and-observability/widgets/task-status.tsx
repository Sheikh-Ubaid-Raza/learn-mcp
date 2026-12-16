import { useEffect, useState } from "react";
import type { ReportStatus } from "../src/sales-reports";
import { formatMoney, useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";

type ReportPayload = { reportId?: string; reports?: ReportStatus[] };
const stages = ["Queued", "Counting orders", "Reading orders", "Computing totals", "Manager approval", "Published"];
const progress: Record<string, number> = {
  queued: 0, starting: 1, "confirming-report-range": 1, "reading-orders": 2,
  "merging-report": 3, waiting_for_approval: 4, published: 5,
};

function TaskStatus() {
  const [reportId, setReportId] = useState<string>();
  const [report, setReport] = useState<ReportStatus>();
  const [error, setError] = useState<string>();
  const { app, isConnected } = useStockroomApp("Stockroom report status", {
    onToolResult(result) {
      const data = result.structuredContent as ReportPayload | undefined;
      const current = data?.reports?.[0];
      if (current) setReport(current);
      setReportId(data?.reportId ?? current?.reportId);
    },
  });

  useEffect(() => {
    if (!app || !isConnected || !reportId) return;
    const connection = app;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await connection.callServerTool({ name: "get_report_status", arguments: { reportId } });
        if (stopped) return;
        const current = (result.structuredContent as ReportPayload | undefined)?.reports?.[0];
        if (!current || result.isError) throw new Error("Report status unavailable.");
        setReport(current);
        setError(undefined);
        if (["published", "refused", "failed"].includes(current.status) ||
            ["terminated", "errored"].includes(current.workflowStatus ?? "")) return;
      } catch {
        if (stopped) return;
        setError("Report status is temporarily unavailable. Retrying…");
      }
      timer = setTimeout(() => void poll(), 3_000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [app, isConnected, reportId]);

  const summary = report?.status === "published" ? report.summary : null;
  const stage = progress[report?.currentStep ?? report?.status ?? "queued"] ?? 0;
  const terminalMessage = report?.refusalReason ||
    (report?.workflowStatus === "errored" ? "The Workflow failed." : undefined) ||
    (report?.workflowStatus === "terminated" ? "The Workflow was cancelled." : undefined);
  return (
    <main>
      <h2>Sales report</h2>
      <p role="status">{error ?? terminalMessage ?? (report?.currentStep === "confirming-report-range"
        ? "Waiting for your confirmation in chat."
        : reportId ? stages[stage] : "Waiting for a report.")}</p>
      {reportId && !terminalMessage && <progress aria-label="Report stage" max={5} value={stage} />}
      {report?.status === "waiting_for_approval" && (
        <p>A company owner or admin can review and approve this report in chat.</p>
      )}
      {summary && (
        <section aria-label="Published report">
          <p>{summary.months[0]?.month} through {summary.months.at(-1)?.month} · {summary.totals.orders} paid orders</p>
          <p><strong>{summary.currency} {formatMoney(summary.totals.revenue)}</strong> in sales · {summary.totals.units} units</p>
          {summary.topProducts.length > 0 && <>
            <h3>Top products</h3>
            <ul>{summary.topProducts.map((product) => (
              <li key={product.productId}>{product.name} · {summary.currency} {formatMoney(product.revenue)}</li>
            ))}</ul>
          </>}
        </section>
      )}
    </main>
  );
}

mount(<TaskStatus />);
