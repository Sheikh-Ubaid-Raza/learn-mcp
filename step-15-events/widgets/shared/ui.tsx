import type { ReactNode } from "react";

export function Shell({ children }: { children: ReactNode }) {
  return <div className="sr-shell">{children}</div>;
}

export function Header({
  title,
  subtitle,
  aside,
}: {
  title: string;
  subtitle?: string;
  aside?: ReactNode;
}) {
  return (
    <header className="sr-header">
      <div>
        <h1 className="sr-title">{title}</h1>
        {subtitle ? <p className="sr-subtitle">{subtitle}</p> : null}
      </div>
      {aside}
    </header>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  const tone =
    status === "paid" || status === "refunded" || status === "pending"
      ? status
      : "neutral";
  return <span className={`sr-badge sr-badge-${tone}`}>{label}</span>;
}

export function Notice({
  kind = "info",
  children,
}: {
  kind?: "info" | "error" | "success";
  children: ReactNode;
}) {
  const role = kind === "error" ? "alert" : "status";
  return (
    <div className={`sr-notice${kind === "info" ? "" : ` sr-notice-${kind}`}`} role={role}>
      <span aria-hidden="true">{kind === "error" ? "⚠" : kind === "success" ? "✓" : "ℹ"}</span>
      <div>{children}</div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="sr-empty">{children}</div>;
}

export function Loading({ label = "Connecting to Stockroom…" }: { label?: string }) {
  return (
    <Shell>
      <div className="sr-panel sr-panel-pad sr-muted" role="status" aria-live="polite">
        {label}
      </div>
    </Shell>
  );
}
