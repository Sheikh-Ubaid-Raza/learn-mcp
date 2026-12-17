import { useEffect, useState } from "react";
import type { ReportStatus } from "../src/sales-reports";
import { useStockroomApp } from "./shared/app";
import { ReportView } from "./shared/library";
import { mount } from "./shared/mount";
import { Header, Notice, Shell } from "./shared/ui";

type ReportPayload = { reportId?: string; reports?: ReportStatus[] };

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
        const result = await connection.callServerTool({
          name: "get_report_status",
          arguments: { reportId },
        });
        if (stopped) return;
        const current = (result.structuredContent as ReportPayload | undefined)?.reports?.[0];
        if (!current || result.isError) throw new Error("Report status unavailable.");
        setReport(current);
        setError(undefined);
        if (
          ["published", "refused", "failed"].includes(current.status) ||
          ["terminated", "errored"].includes(current.workflowStatus ?? "")
        )
          return;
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

  const terminalMessage =
    report?.refusalReason ||
    (report?.workflowStatus === "errored" ? "The Workflow failed." : undefined) ||
    (report?.workflowStatus === "terminated" ? "The Workflow was cancelled." : undefined);

  return (
    <Shell>
      <Header
        title="Sales report"
        subtitle={
          report ? `${report.year} report · approval ${report.approvalStatus}` : "Report status"
        }
      />
      {error ? <Notice>{error}</Notice> : null}
      <ReportView
        status={report?.status ?? "queued"}
        currentStep={report?.currentStep}
        year={report?.year}
        reportId={report?.reportId ?? reportId}
        approvalStatus={report?.approvalStatus}
        refusalReason={report?.refusalReason ?? null}
        message={terminalMessage}
        summary={report?.status === "published" ? report.summary : null}
      />
      {report?.status === "waiting_for_approval" ? (
        <Notice>A company owner or admin can review and approve this report in chat.</Notice>
      ) : null}
    </Shell>
  );
}

mount(<TaskStatus />);
