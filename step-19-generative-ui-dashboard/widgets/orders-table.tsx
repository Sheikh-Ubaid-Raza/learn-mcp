import { useRef, useState } from "react";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { formatMoney, useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import { DataTable, type TableColumn } from "./shared/library";
import {
  readError,
  readStructured,
  type ListOrdersResult,
  type OrderRow,
} from "./shared/types";
import { Header, Loading, Notice, Shell, StatusBadge } from "./shared/ui";

const PAGE_SIZE = 20;

const COLUMNS: TableColumn[] = [
  { key: "order_date", label: "Date", format: "date" },
  { key: "order_id", label: "Order", format: "id" },
  {
    key: "customer_name",
    label: "Customer",
    render: (row) => (
      <>
        {String(row.customer_name ?? "")}
        <span className="sr-muted sr-mono"> · {String(row.customer_id ?? "")}</span>
      </>
    ),
  },
  { key: "status", label: "Status", format: "badge" },
  { key: "line_count", label: "Lines", align: "right", format: "number" },
  { key: "units", label: "Units", align: "right", format: "number" },
  { key: "order_total", label: "Total", align: "right", format: "money" },
];

function OrdersTable() {
  const [pages, setPages] = useState<ListOrdersResult[]>([]);
  const [filters, setFilters] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const nextKey = useRef(0);

  const { app, isConnected, error: connectionError } = useStockroomApp(
    "StockroomOrdersTable",
    {
      onToolInput: (args) => setFilters(args),
      onToolResult: (result: CallToolResult) => {
        if (result.isError) {
          setError(readError(result));
          return;
        }
        const data = readStructured<ListOrdersResult>(result);
        if (data && Array.isArray(data.rows)) {
          setPages([data]);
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

  const latest = pages[pages.length - 1];
  const rows: OrderRow[] = pages.flatMap((page) => page.rows);
  const nextCursor = latest?.hasMore ? latest.nextCursor : undefined;
  const shownTotal = rows.reduce((sum, row) => {
    const n = Number(row.order_total);
    return sum + (Number.isFinite(n) ? Math.round(n * 100) : 0);
  }, 0);

  async function loadNextPage() {
    if (!app || !nextCursor) {
      return;
    }
    setLoadingMore(true);
    setError(null);
    try {
      const result = await app.callServerTool({
        name: "list_orders",
        arguments: {
          ...filters,
          cursor: nextCursor,
          limit: latest?.filters.limit ?? PAGE_SIZE,
        },
      });
      if (result.isError) {
        setError(readError(result));
        return;
      }
      const data = readStructured<ListOrdersResult>(result);
      if (data) {
        setPages((previous) => [...previous, data]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <Shell>
      <Header
        title="Orders"
        subtitle={
          rows.length > 0
            ? `${rows.length} order${rows.length === 1 ? "" : "s"} shown · ${latest?.orgId ?? ""}`
            : "Your company's orders"
        }
        aside={
          rows.length > 0 ? (
            <span className="sr-total">{formatMoney(shownTotal / 100)}</span>
          ) : null
        }
      />

      {error ? <Notice kind="error">{error}</Notice> : null}

      <div className="sr-panel sr-scroll">
        <DataTable
          caption="Orders for the signed-in company"
          columns={COLUMNS}
          rows={rows as unknown as Array<Record<string, unknown>>}
          emptyText="No orders match this request yet."
          getRowKey={(row) => String(row.order_id ?? nextKey.current++)}
          footer={
            <div className="sr-actions">
              <span className="sr-muted">
                {rows.length === 0
                  ? "Nothing to show"
                  : nextCursor
                    ? `Page total ${formatMoney(latest?.pageTotal ?? "0")} · more available`
                    : `Page total ${formatMoney(latest?.pageTotal ?? "0")} · last page`}
              </span>
              {nextCursor ? (
                <button
                  type="button"
                  className="sr-button"
                  onClick={loadNextPage}
                  disabled={loadingMore}
                >
                  {loadingMore ? "Loading…" : "Load next page"}
                </button>
              ) : null}
            </div>
          }
        />
      </div>
    </Shell>
  );
}

mount(<OrdersTable />);
