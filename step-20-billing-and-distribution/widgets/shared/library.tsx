import type { ReactNode } from "react";
import { formatDate, formatMoney } from "./app";
import { Empty, StatusBadge } from "./ui";

/**
 * Stockroom's composable widget library.
 *
 * Every widget in Step 20 is built from these five approved families: KPI
 * cards, tables, bar charts, form primitives and reports. Each component takes
 * consistent, typed props, uses the host's CSS variables through the shared
 * theme, and renders untrusted names and labels as text through React (never
 * as raw HTML).
 */

export interface KpiCardProps {
  label: string;
  value: string;
  detail?: string;
  tone?: "default" | "positive" | "warning";
}

export function KpiCard({ label, value, detail, tone = "default" }: KpiCardProps) {
  return (
    <div className={`sr-kpi-card sr-kpi-${tone}`}>
      <span className="sr-kpi-label">{label}</span>
      <strong className="sr-kpi-value">{value}</strong>
      {detail ? <span className="sr-kpi-detail">{detail}</span> : null}
    </div>
  );
}

export function KpiGrid({ cards }: { cards: KpiCardProps[] }) {
  if (cards.length === 0) {
    return <Empty>No key figures for this view.</Empty>;
  }
  return (
    <div className="sr-kpi-grid">
      {cards.map((card, index) => (
        <KpiCard key={`${card.label}:${index}`} {...card} />
      ))}
    </div>
  );
}

export interface TableColumn {
  key: string;
  label: string;
  align?: "left" | "right";
  format?: "text" | "number" | "money" | "date" | "badge" | "id";
  render?: (row: Record<string, unknown>) => ReactNode;
}

export interface DataTableProps {
  caption: string;
  columns: TableColumn[];
  rows: Array<Record<string, unknown>>;
  emptyText?: string;
  getRowKey?: (row: Record<string, unknown>, index: number) => string;
  footer?: ReactNode;
}

function cellContent(row: Record<string, unknown>, column: TableColumn): ReactNode {
  if (column.render) {
    return column.render(row);
  }
  const value = row[column.key];
  if (value === null || value === undefined || value === "") {
    return "-";
  }
  switch (column.format) {
    case "date":
      return formatDate(String(value));
    case "money":
      return formatMoney(String(value));
    case "badge":
      return <StatusBadge status={String(value)} />;
    case "id":
      return <span className="sr-mono">{String(value)}</span>;
    case "number":
      return String(value);
    default:
      return String(value);
  }
}

export function DataTable({
  caption,
  columns,
  rows,
  emptyText = "Nothing to show yet.",
  getRowKey,
  footer,
}: DataTableProps) {
  if (rows.length === 0) {
    return <Empty>{emptyText}</Empty>;
  }
  return (
    <>
      <table className="sr-table">
        <caption className="sr-sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={column.align === "right" ? "sr-num" : undefined}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={getRowKey ? getRowKey(row, index) : String(index)}>
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={column.align === "right" ? "sr-num" : undefined}
                >
                  {cellContent(row, column)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {footer}
    </>
  );
}

export interface ChartRow {
  key: string;
  label: string;
  value: number;
  detail?: string;
}

export interface BarChartProps {
  rows: ChartRow[];
  currency?: string;
  ariaLabel?: string;
  emptyText?: string;
}

export function BarChart({
  rows,
  currency,
  ariaLabel = "Bar chart",
  emptyText = "No values to chart yet.",
}: BarChartProps) {
  if (rows.length === 0) {
    return <Empty>{emptyText}</Empty>;
  }
  const maxValue = Math.max(0, ...rows.map((row) => row.value || 0));
  return (
    <div className="sr-bars" role="group" aria-label={ariaLabel}>
      {rows.map((row) => {
        const value = Number.isFinite(row.value) ? row.value : 0;
        const percent = maxValue > 0 ? Math.max((value / maxValue) * 100, 1.5) : 0;
        const formatted = currency
          ? `${currency} ${formatMoney(value)}`
          : formatMoney(value);
        return (
          <div className="sr-bar-row" key={row.key}>
            <span className="sr-bar-label" title={row.label}>
              {row.label}
            </span>
            <div
              className="sr-bar-track"
              role="img"
              aria-label={`${row.label}: ${formatted}${row.detail ? `, ${row.detail}` : ""}`}
            >
              <div className="sr-bar-fill" style={{ width: `${percent}%` }} />
            </div>
            <span className="sr-bar-value">
              {formatted}
              {row.detail ? <span className="sr-muted"> - {row.detail}</span> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export interface ReportSummaryData {
  currency: string;
  totals: {
    orders: number;
    units: number;
    revenue: number;
  };
  months?: Array<{ month: string; revenue: number }>;
  topProducts: Array<{ name: string; units: number; revenue: number }>;
  topCustomers?: Array<{ name: string; revenue: number }>;
}

export interface ReportViewProps {
  status: string;
  currentStep?: string | null;
  year?: number;
  reportId?: string;
  approvalStatus?: string;
  refusalReason?: string | null;
  message?: string;
  summary?: ReportSummaryData | null;
}

const REPORT_STAGES = [
  "Queued",
  "Counting orders",
  "Reading orders",
  "Computing totals",
  "Manager approval",
  "Published",
];

const REPORT_PROGRESS: Record<string, number> = {
  queued: 0,
  starting: 1,
  "confirming-report-range": 1,
  "reading-orders": 2,
  "merging-report": 3,
  waiting_for_approval: 4,
  published: 5,
};

export function ReportView({
  status,
  currentStep,
  year,
  reportId,
  approvalStatus,
  refusalReason,
  message,
  summary,
}: ReportViewProps) {
  const stage = REPORT_PROGRESS[currentStep ?? status] ?? 0;
  const statusLabel =
    message ??
    refusalReason ??
    (status === "waiting_for_approval"
      ? "Waiting for an owner or admin to approve this report."
      : status === "published"
        ? "Published"
        : REPORT_STAGES[stage] ?? status);

  return (
    <div className="sr-report">
      <div className="sr-panel sr-panel-pad sr-stack">
        <p className="sr-muted" role="status">
          {statusLabel}
        </p>
        {reportId ? (
          <p className="sr-mono sr-muted">
            {reportId}
            {year ? ` - ${year}` : ""}
            {approvalStatus ? ` - approval ${approvalStatus}` : ""}
          </p>
        ) : null}
        {status !== "published" && status !== "refused" && status !== "failed" ? (
          <progress aria-label="Report stage" max={5} value={stage}>
            {REPORT_STAGES[stage]}
          </progress>
        ) : null}
      </div>

      {summary ? (
        <section aria-label="Published report" className="sr-panel sr-panel-pad sr-stack">
          <KpiGrid
            cards={[
              {
                label: "Published revenue",
                value: `${summary.currency} ${formatMoney(summary.totals.revenue)}`,
                detail: `${summary.totals.orders} paid order(s) - ${summary.totals.units} unit(s)`,
              },
            ]}
          />
          {summary.topProducts.length > 0 ? (
            <div>
              <h3 className="sr-report-heading">Top products</h3>
              <ul className="sr-report-list">
                {summary.topProducts.map((product) => (
                  <li key={product.name}>
                    {product.name} - {summary.currency} {formatMoney(product.revenue)} ({product.units} units)
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function FormField({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="sr-field">
      <label className="sr-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
    </div>
  );
}

export function ReviewList({ children }: { children: ReactNode }) {
  return <dl className="sr-kv">{children}</dl>;
}

/**
 * A titled section inside a composed dashboard. Tables, charts, forms and
 * reports all use it, so every block has the same heading and spacing.
 */
export function DashboardSection({
  title,
  subtitle,
  aside,
  children,
}: {
  title: string;
  subtitle?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="sr-block" aria-label={title}>
      <div className="sr-block-head">
        <div>
          <h2 className="sr-block-title">{title}</h2>
          {subtitle ? <p className="sr-block-subtitle">{subtitle}</p> : null}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}
