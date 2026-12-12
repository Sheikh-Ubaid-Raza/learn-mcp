import { useState } from "react";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { formatMoney, useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import {
  readError,
  readStructured,
  type SalesSummaryResult,
} from "./shared/types";
import { Empty, Header, Loading, Notice, Shell } from "./shared/ui";

type GroupBy = SalesSummaryResult["groupBy"];

const GROUPS: Array<{ value: GroupBy; label: string }> = [
  { value: "month", label: "By month" },
  { value: "product", label: "Top products" },
  { value: "customer", label: "Top customers" },
];

function SalesChart() {
  const [data, setData] = useState<SalesSummaryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const { app, isConnected, error: connectionError } = useStockroomApp(
    "StockroomSalesChart",
    {
      onToolResult: (result: CallToolResult) => {
        if (result.isError) {
          setError(readError(result));
          return;
        }
        const summary = readStructured<SalesSummaryResult>(result);
        if (summary && Array.isArray(summary.rows)) {
          setData(summary);
          setError(null);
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

  async function switchGroup(groupBy: GroupBy) {
    if (!app || loading) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await app.callServerTool({
        name: "get_sales_summary",
        arguments: {
          groupBy,
          ...(data?.dateFrom ? { dateFrom: data.dateFrom } : {}),
          ...(data?.dateTo ? { dateTo: data.dateTo } : {}),
        },
      });
      if (result.isError) {
        setError(readError(result));
        return;
      }
      const summary = readStructured<SalesSummaryResult>(result);
      if (summary) {
        setData(summary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  const maxRevenue = Math.max(
    0,
    ...(data?.rows.map((row) => Number(row.revenue) || 0) ?? [0]),
  );

  return (
    <Shell>
      <Header
        title="Sales"
        subtitle={
          data
            ? `${data.orderCount} paid order${data.orderCount === 1 ? "" : "s"} · ${
                GROUPS.find((group) => group.value === data.groupBy)?.label ??
                "Revenue"
              }`
            : "Paid revenue for your company"
        }
        aside={data ? <span className="sr-total">{formatMoney(data.totalRevenue)}</span> : null}
      />

      <div className="sr-pills" role="group" aria-label="Group revenue by">
        {GROUPS.map((group) => (
          <button
            key={group.value}
            type="button"
            className="sr-pill"
            aria-pressed={data?.groupBy === group.value}
            onClick={() => switchGroup(group.value)}
            disabled={loading}
          >
            {group.label}
          </button>
        ))}
      </div>

      {error ? <Notice kind="error">{error}</Notice> : null}

      <div className="sr-panel">
        {!data ? (
          <Empty>Waiting for sales data…</Empty>
        ) : data.rows.length === 0 ? (
          <Empty>No paid orders in this range.</Empty>
        ) : (
          <div className="sr-bars">
            {data.rows.map((row) => {
              const revenue = Number(row.revenue) || 0;
              const percent = maxRevenue > 0 ? Math.max((revenue / maxRevenue) * 100, 1.5) : 0;
              const detail =
                row.units !== undefined
                  ? `${row.units} unit${row.units === 1 ? "" : "s"}`
                  : row.order_count !== undefined
                    ? `${row.order_count} order${row.order_count === 1 ? "" : "s"}`
                    : "";
              return (
                <div className="sr-bar-row" key={`${data.groupBy}:${row.key}`}>
                  <span className="sr-bar-label" title={row.label}>
                    {row.label}
                  </span>
                  <div
                    className="sr-bar-track"
                    role="img"
                    aria-label={`${row.label}: ${formatMoney(row.revenue)}${detail ? `, ${detail}` : ""}`}
                  >
                    <div className="sr-bar-fill" style={{ width: `${percent}%` }} />
                  </div>
                  <span className="sr-bar-value">
                    {formatMoney(row.revenue)}
                    {detail ? <span className="sr-muted"> · {detail}</span> : null}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {data?.note ? (
          <div className="sr-actions">
            <span className="sr-muted">{data.note}</span>
          </div>
        ) : null}
      </div>
    </Shell>
  );
}

mount(<SalesChart />);
