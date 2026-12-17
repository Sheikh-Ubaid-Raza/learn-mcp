import { useState } from "react";
import { useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import { formatUsd, type ReorderFormOptionsResult } from "./shared/types";
import { Empty, Header, Loading, Notice, Shell } from "./shared/ui";

function ReorderFormApp() {
  const [options, setOptions] = useState<ReorderFormOptionsResult | null>(null);
  const [supplierId, setSupplierId] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState(10);
  const [notes, setNotes] = useState("");
  const [statusMsg, setStatusMsg] = useState<{ kind: "info" | "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const { app, error } = useStockroomApp("Stockroom Reorder Form", {
    onToolResult: (result) => {
      const sc = result.structuredContent as unknown as ReorderFormOptionsResult | undefined;
      if (sc && Array.isArray(sc.suppliers) && Array.isArray(sc.products)) {
        setOptions(sc);
        const firstSupplier = sc.suppliers[0]?.id ?? "";
        const matchingProduct = sc.products.find((p) => p.supplierId === firstSupplier) ?? sc.products[0];
        setSupplierId((prev) => prev || firstSupplier);
        if (matchingProduct) {
          setProductId((prev) => prev || matchingProduct.id);
          setQuantity(matchingProduct.reorderQuantity);
        }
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

  if (!options) {
    return <Loading label="Loading suppliers and SKUs…" />;
  }

  if (options.suppliers.length === 0 || options.products.length === 0) {
    return (
      <Shell>
        <Header title="Reorder Form" />
        <Empty>No suppliers or products available yet.</Empty>
      </Shell>
    );
  }

  const supplierProducts = options.products.filter((p) => p.supplierId === supplierId);
  const activeProducts = supplierProducts.length > 0 ? supplierProducts : options.products;
  const selectedProduct = activeProducts.find((p) => p.id === productId) ?? activeProducts[0];

  async function handleAddToDraft() {
    if (!app || !selectedProduct) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await app.callServerTool({
        name: "add_to_po_draft",
        arguments: {
          supplierId,
          notes,
          items: [{ productId: selectedProduct.id, quantity }],
        },
      });
      if (res.isError) {
        setStatusMsg({ kind: "error", text: "Could not add item to PO draft." });
      } else {
        setStatusMsg({
          kind: "success",
          text: `Added ${quantity} × ${selectedProduct.sku} to your PO draft. Ask the assistant to view or submit your draft.`,
        });
      }
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to update draft.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <Header
        title="Stockroom Reorder Form"
        subtitle="Stage items into your persistent PO draft"
      />

      {statusMsg ? <Notice kind={statusMsg.kind}>{statusMsg.text}</Notice> : null}

      <div className="sr-panel sr-panel-pad">
        <div className="sr-form-grid">
          <label className="sr-field">
            <span>Supplier</span>
            <select
              value={supplierId}
              onChange={(e) => {
                const nextSup = e.target.value;
                setSupplierId(nextSup);
                const first = options.products.find((p) => p.supplierId === nextSup);
                if (first) {
                  setProductId(first.id);
                  setQuantity(first.reorderQuantity);
                }
              }}
            >
              {options.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.leadTimeDays}d lead)
                </option>
              ))}
            </select>
          </label>

          <label className="sr-field">
            <span>Product</span>
            <select
              value={selectedProduct?.id ?? ""}
              onChange={(e) => {
                const next = activeProducts.find((p) => p.id === e.target.value);
                setProductId(e.target.value);
                if (next) setQuantity(next.reorderQuantity);
              }}
            >
              {activeProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} — {p.name} (avail {p.available}, cost {formatUsd(p.unitCostCents)})
                </option>
              ))}
            </select>
          </label>

          <label className="sr-field">
            <span>Quantity</span>
            <input
              type="number"
              min={1}
              max={10000}
              value={quantity}
              onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>

          <label className="sr-field">
            <span>PO Notes</span>
            <input
              type="text"
              maxLength={300}
              placeholder="Optional delivery or reorder note"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
        </div>

        <div className="sr-actions">
          <button
            type="button"
            className="sr-btn sr-btn-primary"
            disabled={busy || !selectedProduct}
            onClick={handleAddToDraft}
          >
            {busy ? "Adding…" : "Add to PO Draft"}
          </button>
        </div>
      </div>
    </Shell>
  );
}

mount(<ReorderFormApp />);
