import { useState } from "react";
import { useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import { formatUsd, type InventoryKpiResult } from "./shared/types";
import { Empty, Header, Loading, Notice, Shell } from "./shared/ui";

function KpiDashboardApp() {
  const [kpis, setKpis] = useState<InventoryKpiResult | null>(null);

  const { error } = useStockroomApp("Stockroom KPI Dashboard", {
    onToolResult: (result) => {
      const sc = result.structuredContent as unknown as InventoryKpiResult | undefined;
      if (sc && typeof sc.totalSkus === "number") {
        setKpis(sc);
      }
    },
  });

  if (error) {
    return (
      <Shell>
        <Notice kind="error">{error.message}</Notice>
      </Shell>
    );
  }

  if (!kpis) {
    return <Loading label="Loading inventory KPIs…" />;
  }

  const maxCategoryValue = Math.max(
    1,
    ...kpis.byCategory.map((c) => c.valueCents),
  );

  return (
    <Shell>
      <Header
        title="Stockroom Inventory KPIs"
        subtitle={`${kpis.totalSkus} SKUs • ${kpis.totalUnitsOnHand.toLocaleString()} total units`}
      />

      <div className="sr-kpi-grid">
        <div className="sr-panel sr-panel-pad">
          <div className="sr-muted">Inventory Value</div>
          <div className="sr-kpi-val">{formatUsd(kpis.totalInventoryValueCents)}</div>
        </div>
        <div className="sr-panel sr-panel-pad">
          <div className="sr-muted">Low Stock / Out</div>
          <div className="sr-kpi-val">
            {kpis.lowStockCount} / {kpis.outOfStockCount}
          </div>
        </div>
        <div className="sr-panel sr-panel-pad">
          <div className="sr-muted">Open Purchase Orders</div>
          <div className="sr-kpi-val">
            {kpis.openPoCount} ({formatUsd(kpis.openPoValueCents)})
          </div>
        </div>
      </div>

      {kpis.byCategory.length === 0 ? (
        <Empty>No inventory categories yet.</Empty>
      ) : (
        <div className="sr-panel sr-panel-pad">
          <h2 className="sr-section-title">Value by Category</h2>
          <div className="sr-bars">
            {kpis.byCategory.map((cat) => {
              const pct = Math.max(4, Math.round((cat.valueCents / maxCategoryValue) * 100));
              return (
                <div key={cat.category} className="sr-bar-row">
                  <div className="sr-bar-label">
                    <span>{cat.category} ({cat.skuCount} SKUs)</span>
                    <span>{formatUsd(cat.valueCents)}</span>
                  </div>
                  <div className="sr-bar-track">
                    <div className="sr-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Shell>
  );
}

mount(<KpiDashboardApp />);
