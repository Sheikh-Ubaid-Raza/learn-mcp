import { useState } from "react";
import { useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import { formatUsd, type PoCardResult } from "./shared/types";
import { Empty, Header, Loading, Notice, Shell, StatusBadge } from "./shared/ui";

function PoCardApp() {
  const [data, setData] = useState<PoCardResult | null>(null);

  const { error } = useStockroomApp("Stockroom Purchase Order", {
    onToolResult: (result) => {
      const sc = result.structuredContent as unknown as PoCardResult | undefined;
      if (sc && (sc.order || Array.isArray(sc.orders))) {
        setData(sc);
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
    return <Loading label="Loading purchase order…" />;
  }

  if (data.order) {
    const po = data.order;
    const items = data.items ?? [];
    return (
      <Shell>
        <Header
          title={`Purchase Order ${po.id}`}
          subtitle={`${po.supplier_name} • Created ${po.created_at.slice(0, 10)}`}
          aside={<StatusBadge status={po.status} />}
        />

        <div className="sr-panel sr-panel-pad">
          <div className="sr-kpi-row">
            <div>
              <div className="sr-muted">Total</div>
              <strong>{formatUsd(po.total_cents)}</strong>
            </div>
            <div>
              <div className="sr-muted">Line Items</div>
              <strong>{items.length}</strong>
            </div>
            <div>
              <div className="sr-muted">Approved By</div>
              <strong>{po.approved_by ?? "Pending"}</strong>
            </div>
          </div>
          {po.notes ? <p className="sr-muted">{po.notes}</p> : null}
        </div>

        <div className="sr-panel">
          <table className="sr-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Product</th>
                <th>Qty</th>
                <th>Unit Cost</th>
                <th>Line Total</th>
              </tr>
            </thead>
            <tbody>
              {items.map((line) => (
                <tr key={line.id}>
                  <td><code>{line.sku}</code></td>
                  <td>{line.product_name}</td>
                  <td>{line.quantity}</td>
                  <td>{formatUsd(line.unit_cost_cents)}</td>
                  <td>{formatUsd(line.line_total_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Shell>
    );
  }

  const orders = data.orders ?? [];
  return (
    <Shell>
      <Header
        title="Purchase Orders"
        subtitle={`${orders.length} of ${data.total ?? orders.length} orders`}
      />
      {orders.length === 0 ? (
        <Empty>No purchase orders found.</Empty>
      ) : (
        <div className="sr-panel">
          <table className="sr-table">
            <thead>
              <tr>
                <th>PO ID</th>
                <th>Supplier</th>
                <th>Status</th>
                <th>Items</th>
                <th>Total</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((po) => (
                <tr key={po.id}>
                  <td><code>{po.id}</code></td>
                  <td>{po.supplier_name}</td>
                  <td><StatusBadge status={po.status} /></td>
                  <td>{po.item_count}</td>
                  <td>{formatUsd(po.total_cents)}</td>
                  <td>{po.created_at.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Shell>
  );
}

mount(<PoCardApp />);
