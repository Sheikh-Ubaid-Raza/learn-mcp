import { useState } from "react";
import { useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import { formatUsd, type StockTableResult } from "./shared/types";
import { Empty, Header, Loading, Notice, Shell, StatusBadge } from "./shared/ui";

function StockTableApp() {
  const [data, setData] = useState<StockTableResult | null>(null);
  const [filterLow, setFilterLow] = useState(false);

  const { app, error } = useStockroomApp("Stockroom Stock Table", {
    onToolResult: (result) => {
      const sc = result.structuredContent as unknown as StockTableResult | undefined;
      if (sc && Array.isArray(sc.items)) {
        setData(sc);
        setFilterLow(Boolean(sc.lowStockOnly));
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

  if (!data) {
    return <Loading label="Loading stock levels…" />;
  }

  const visible = filterLow
    ? data.items.filter((i) => i.stock_status !== "ok")
    : data.items;

  return (
    <Shell>
      <Header
        title="Stockroom Stock Levels"
        subtitle={`${visible.length} of ${data.total} SKUs shown`}
        aside={
          <button
            type="button"
            className="sr-btn"
            onClick={() => setFilterLow((prev) => !prev)}
            disabled={!app}
          >
            {filterLow ? "Show all SKUs" : "Low stock only"}
          </button>
        }
      />

      {visible.length === 0 ? (
        <Empty>No matching SKUs in this view.</Empty>
      ) : (
        <div className="sr-panel">
          <table className="sr-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Product</th>
                <th>Supplier</th>
                <th>On Hand</th>
                <th>Avail</th>
                <th>Reorder Pt</th>
                <th>Status</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => (
                <tr key={item.id}>
                  <td><code>{item.sku}</code></td>
                  <td>
                    <div>{item.name}</div>
                    <div className="sr-muted">{item.category}</div>
                  </td>
                  <td>{item.supplier_name}</td>
                  <td>{item.on_hand}</td>
                  <td>{item.available}</td>
                  <td>{item.reorder_point}</td>
                  <td><StatusBadge status={item.stock_status} /></td>
                  <td>{formatUsd(item.stock_value_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Shell>
  );
}

mount(<StockTableApp />);
