import { useState } from "react";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { formatDate, formatMoney, useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import {
  readError,
  readStructured,
  type ListOrdersResult,
  type OrderRow,
} from "./shared/types";
import {
  Empty,
  Header,
  Loading,
  Notice,
  Shell,
  StatusBadge,
} from "./shared/ui";

const PAGE_SIZE = 20;

function OrdersTable() {
  const [pages, setPages] = useState<ListOrdersResult[]>([]);
  const [filters, setFilters] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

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
        {rows.length === 0 ? (
          <Empty>No orders match this request yet.</Empty>
        ) : (
          <table className="sr-table">
            <caption className="sr-sr-only">
              Orders for the signed-in company
            </caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Order</th>
                <th scope="col">Customer</th>
                <th scope="col">Status</th>
                <th scope="col" className="sr-num">
                  Lines
                </th>
                <th scope="col" className="sr-num">
                  Units
                </th>
                <th scope="col" className="sr-num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.order_id}>
                  <td>{formatDate(row.order_date)}</td>
                  <td className="sr-mono">{row.order_id}</td>
                  <td>
                    {row.customer_name}
                    <span className="sr-muted sr-mono"> · {row.customer_id}</span>
                  </td>
                  <td>
                    <StatusBadge status={row.status} />
                  </td>
                  <td className="sr-num">{row.line_count}</td>
                  <td className="sr-num">{row.units}</td>
                  <td className="sr-num">{formatMoney(row.order_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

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
    </Shell>
  );
}

mount(<OrdersTable />);
