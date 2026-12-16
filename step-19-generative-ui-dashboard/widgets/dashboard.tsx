import { useState } from "react";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { formatMoney, useStockroomApp } from "./shared/app";
import {
  BarChart,
  DashboardSection,
  DataTable,
  KpiGrid,
  ReportView,
  type TableColumn,
} from "./shared/library";
import { mount } from "./shared/mount";
import { OrderFormView, type WidgetToolClient } from "./shared/order-form-view";
import {
  readError,
  readStructured,
  type DashboardBlock,
  type DashboardComposition,
} from "./shared/types";
import { Header, Loading, Notice, Shell } from "./shared/ui";

function isComposition(value: unknown): value is DashboardComposition {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.title === "string" && Array.isArray(record.blocks);
}

function fallbackMessage(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return typeof record.fallbackText === "string" ? record.fallbackText : null;
}

function DashboardBlockView({
  block,
  client,
}: {
  block: DashboardBlock;
  client: WidgetToolClient | null;
}) {
  switch (block.kind) {
    case "kpi":
      return (
        <DashboardSection title={block.title ?? "Key figures"}>
          <KpiGrid cards={block.cards} />
        </DashboardSection>
      );

    case "chart":
      return (
        <DashboardSection
          title={block.title}
          subtitle={block.subtitle}
          aside={
            <span className="sr-total">
              {block.currency} {formatMoney(block.totalRevenue)}
            </span>
          }
        >
          <div className="sr-panel">
            <BarChart
              rows={block.rows}
              currency={block.currency}
              ariaLabel={`${block.title} bar chart`}
              emptyText="No paid orders in this range."
            />
            {block.note ? <div className="sr-note">{block.note}</div> : null}
          </div>
        </DashboardSection>
      );

    case "table": {
      const columns: TableColumn[] = block.columns.map((column) => ({
        key: column.key,
        label: column.label,
        align: column.align,
        format: column.format,
      }));
      return (
        <DashboardSection title={block.title} subtitle={block.subtitle}>
          <div className="sr-panel sr-scroll">
            <DataTable
              caption={block.title}
              columns={columns}
              rows={block.rows}
              emptyText={block.emptyText ?? "Nothing to show yet."}
              footer={
                block.note ? <div className="sr-note">{block.note}</div> : undefined
              }
            />
          </div>
        </DashboardSection>
      );
    }

    case "report": {
      if (!block.report) {
        return (
          <DashboardSection title={block.title} subtitle={block.subtitle}>
            <Notice>{block.message ?? "No sales report yet."}</Notice>
          </DashboardSection>
        );
      }
      const report = block.report;
      return (
        <DashboardSection title={block.title} subtitle={block.subtitle}>
          <ReportView
            status={report.status}
            currentStep={report.currentStep ?? undefined}
            year={report.year}
            reportId={report.reportId}
            approvalStatus={report.approvalStatus}
            refusalReason={report.refusalReason}
            summary={report.summary}
          />
        </DashboardSection>
      );
    }

    case "form":
      return (
        <DashboardSection title={block.title} subtitle={block.subtitle}>
          <OrderFormView client={client} />
        </DashboardSection>
      );
  }
}

function Dashboard() {
  const [composition, setComposition] = useState<DashboardComposition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const { app, isConnected, error: connectionError } = useStockroomApp(
    "StockroomDashboard",
    {
      onToolResult: (result: CallToolResult) => {
        if (result.isError) {
          setError(readError(result));
          return;
        }
        const data = readStructured<unknown>(result);
        if (isComposition(data)) {
          setComposition(data);
          setError(null);
          return;
        }
        const fallback = fallbackMessage(data);
        if (fallback) {
          setComposition(null);
          setError(fallback);
        }
      },
    },
  );

  if (connectionError) {
    return (
      <Shell>
        <Notice kind="error">Could not connect to the chat host: {connectionError.message}</Notice>
      </Shell>
    );
  }
  if (!isConnected) {
    return <Loading />;
  }

  async function refresh() {
    if (!app || !composition || loading) return;
    setLoading(true);
    setError(null);
    try {
      const result = await app.callServerTool({
        name: "compose_dashboard",
        arguments: composition.layout as unknown as Record<string, unknown>,
      });
      if (result.isError) {
        setError(readError(result));
        return;
      }
      const data = readStructured<unknown>(result);
      if (isComposition(data)) {
        setComposition(data);
        return;
      }
      setError(fallbackMessage(data) ?? "The server returned no dashboard composition.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  if (!composition) {
    return (
      <Shell>
        <Header title="Sales dashboard" subtitle="Waiting for a dashboard request…" />
        {error ? <Notice kind="error">{error}</Notice> : <Loading label="Loading dashboard…" />}
      </Shell>
    );
  }

  return (
    <Shell>
      <Header
        title={composition.title}
        subtitle={
          composition.subtitle ??
          `${composition.blocks.length} block(s) · ${composition.viewerRole} view · refreshed ${composition.generatedAt.slice(0, 16).replace("T", " ")} UTC`
        }
        aside={
          <button type="button" className="sr-button" onClick={refresh} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        }
      />

      {error ? <Notice kind="error">{error}</Notice> : null}

      {composition.blocks.map((block, index) => (
        <DashboardBlockView
          key={`${block.kind}:${index}`}
          block={block}
          client={app}
        />
      ))}

      {(composition.notes ?? []).map((note, index) => (
        <Notice key={`note:${index}`}>{note}</Notice>
      ))}
    </Shell>
  );
}

mount(<Dashboard />);
