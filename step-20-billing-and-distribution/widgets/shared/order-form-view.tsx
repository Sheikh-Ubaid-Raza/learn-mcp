import { useEffect, useRef, useState } from "react";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { formatMoney } from "./app";
import { FormField, ReviewList } from "./library";
import {
  readError,
  readStructured,
  type CreateOrderResult,
  type OrderFormOptions,
} from "./types";
import { Header, Loading, Notice, Shell } from "./ui";

/**
 * The order-entry form, reusable inside the standalone order-form widget and
 * as the `form` block of a composed dashboard. It receives the host app's
 * client instead of opening a second MCP Apps connection.
 */
export interface WidgetToolClient {
  callServerTool(params: {
    name: string;
    arguments?: Record<string, unknown>;
  }): Promise<CallToolResult>;
  updateModelContext?: (params: {
    content: Array<{ type: "text"; text: string }>;
  }) => Promise<unknown>;
  sendMessage?: (params: {
    role: "user";
    content: Array<{ type: "text"; text: string }>;
  }) => Promise<unknown>;
}

interface DraftLine {
  key: number;
  productId: string;
  quantity: number;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function OrderFormView({ client }: { client: WidgetToolClient | null }) {
  const [options, setOptions] = useState<OrderFormOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [orderDate, setOrderDate] = useState(todayIso());
  const [status, setStatus] = useState<"pending" | "paid">("pending");
  const [lines, setLines] = useState<DraftLine[]>([
    { key: 1, productId: "", quantity: 1 },
  ]);
  const [step, setStep] = useState<"edit" | "review" | "done">("edit");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateOrderResult | null>(null);
  const [confirmationToken, setConfirmationToken] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const nextKey = useRef(2);

  useEffect(() => {
    if (!client) {
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const result = await client.callServerTool({
          name: "get_order_form_options",
          arguments: {},
        });
        if (cancelled) {
          return;
        }
        if (result.isError) {
          setOptionsError(readError(result));
          return;
        }
        const loaded = readStructured<OrderFormOptions>(result);
        if (!loaded) {
          setOptionsError("The server returned no customer or product options.");
          return;
        }
        setOptions(loaded);
        setCustomerId((current) => current || loaded.customers[0]?.customerId || "");
        setLines((current) =>
          current.map((line) => ({
            ...line,
            productId: line.productId || loaded.products[0]?.productId || "",
          })),
        );
      } catch (err) {
        if (!cancelled) {
          setOptionsError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client]);

  if (optionsError) {
    return (
      <Shell>
        <Header title="New order" subtitle="Your company's customers and products" />
        <Notice kind="error">{optionsError}</Notice>
      </Shell>
    );
  }
  if (!options) {
    return <Loading label="Loading customers and products..." />;
  }

  // A local binding, because the hoisted handlers below cannot see narrowing.
  const formOptions = options;

  const customer = formOptions.customers.find((item) => item.customerId === customerId);
  const productById = new Map(
    formOptions.products.map((product) => [product.productId, product]),
  );
  const validLines = lines.filter(
    (line) => line.productId && Number.isInteger(line.quantity) && line.quantity > 0,
  );
  const totalCents = validLines.reduce((sum, line) => {
    const product = productById.get(line.productId);
    if (!product) {
      return sum;
    }
    return sum + Math.round(Number(product.catalogPrice) * 100) * line.quantity;
  }, 0);

  function updateLine(key: number, patch: Partial<DraftLine>) {
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
  }

  function addLine() {
    const key = nextKey.current++;
    setLines((current) => [
      ...current,
      {
        key,
        productId: formOptions.products[0]?.productId ?? "",
        quantity: 1,
      },
    ]);
  }

  function removeLine(key: number) {
    setLines((current) =>
      current.length === 1 ? current : current.filter((line) => line.key !== key),
    );
  }

  function review() {
    if (!customerId) {
      setFormError("Choose a customer before reviewing the order.");
      return;
    }
    if (validLines.length === 0) {
      setFormError("Add at least one product with a quantity of 1 or more.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) {
      setFormError("Choose a valid order date.");
      return;
    }
    setFormError(null);
    setStep("review");
  }

  async function submit() {
    if (!client) {
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const result = await client.callServerTool({
        name: "create_order",
        arguments: {
          ...(confirmationToken ? { confirmationToken, confirmation } : {}),
          customerId,
          orderDate,
          status,
          items: validLines.map((line) => ({
            productId: line.productId,
            quantity: line.quantity,
          })),
        },
      });
      if (result.isError) {
        setConfirmationToken(null);
        setConfirmation("");
        setFormError(readError(result));
        return;
      }
      const pending = readStructured<{
        confirmationRequired?: boolean;
        confirmationToken?: string;
      }>(result);
      if (pending?.confirmationRequired && pending.confirmationToken) {
        setConfirmationToken(pending.confirmationToken);
        setFormError(
          "No order has been created. Review the order and type CONFIRM below to approve it.",
        );
        return;
      }
      const order = readStructured<CreateOrderResult>(result);
      if (!order) {
        setFormError(
          "No order details received. Check the chat confirmation form or ask the assistant to check your orders before retrying.",
        );
        return;
      }
      setCreated(order);
      setStep("done");

      // Tell the model what happened without spending a visible chat turn first.
      try {
        await client.updateModelContext?.({
          content: [
            {
              type: "text",
              text: `The user created order ${order.orderId} for ${order.customerName} (${order.orderDate}) through the order form. Total ${order.total} ${status}.`,
            },
          ],
        });
        await client.sendMessage?.({
          role: "user",
          content: [
            {
              type: "text",
              text: `I created order ${order.orderId} for ${order.customerName} through the order form (total ${order.total}).`,
            },
          ],
        });
      } catch {
        // The order is already saved; a host that refuses messages is not a failure.
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  function reset() {
    setCreated(null);
    setStep("edit");
    setFormError(null);
    setCustomerId(formOptions.customers[0]?.customerId ?? "");
    setOrderDate(todayIso());
    setStatus("pending");
    setLines([
      {
        key: nextKey.current++,
        productId: formOptions.products[0]?.productId ?? "",
        quantity: 1,
      },
    ]);
  }

  if (step === "done" && created) {
    return (
      <Shell>
        <Header
          title="Order created"
          subtitle={`${created.customerName} - ${created.orderDate}`}
          aside={<span className="sr-total">{formatMoney(created.total)}</span>}
        />
        <Notice kind="success">
          Order <strong className="sr-mono">{created.orderId}</strong> is saved for your company.
        </Notice>
        <div className="sr-panel sr-panel-pad">
          <ReviewList>
            <dt>Customer</dt>
            <dd>
              {created.customerName} <span className="sr-mono sr-muted">({created.customerId})</span>
            </dd>
            <dt>Date</dt>
            <dd>{created.orderDate}</dd>
            <dt>Status</dt>
            <dd>{created.status}</dd>
            {created.items.map((item) => (
              <div key={item.lineNo} style={{ display: "contents" }}>
                <dt>Line {item.lineNo}</dt>
                <dd>
                  {item.productName} - {item.quantity} @ {formatMoney(item.unitPrice)} ={" "}
                  {formatMoney(item.lineTotal)}
                </dd>
              </div>
            ))}
            <dt>Total</dt>
            <dd>
              <strong>{formatMoney(created.total)}</strong>
            </dd>
          </ReviewList>
        </div>
        <div className="sr-actions">
          <span className="sr-muted">Saved through create_order, re-checked against your company.</span>
          <button type="button" className="sr-button" onClick={reset}>
            New order
          </button>
        </div>
      </Shell>
    );
  }

  if (step === "review") {
    return (
      <Shell>
        <Header
          title="Review order"
          subtitle={`${customer?.name ?? "Customer"} - ${orderDate}`}
          aside={<span className="sr-total">{formatMoney(totalCents / 100)}</span>}
        />
        {formError ? <Notice kind="error">{formError}</Notice> : null}
        {confirmationToken ? (
          <label className="sr-field">
            Type CONFIRM to create this order
            <input
              className="sr-input"
              value={confirmation}
              maxLength={20}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </label>
        ) : null}
        <div className="sr-panel sr-panel-pad">
          <ReviewList>
            <dt>Customer</dt>
            <dd>
              {customer?.name ?? customerId}{" "}
              <span className="sr-mono sr-muted">({customerId})</span>
            </dd>
            <dt>Date</dt>
            <dd>{orderDate}</dd>
            <dt>Status</dt>
            <dd>{status}</dd>
            {validLines.map((line, index) => {
              const product = productById.get(line.productId);
              const lineTotal = product
                ? (Math.round(Number(product.catalogPrice) * 100) * line.quantity) / 100
                : 0;
              return (
                <div key={line.key} style={{ display: "contents" }}>
                  <dt>Line {index + 1}</dt>
                  <dd>
                    {product?.name ?? line.productId} - {line.quantity} @{" "}
                    {formatMoney(product?.catalogPrice ?? "0")} = {formatMoney(lineTotal)}
                  </dd>
                </div>
              );
            })}
            <dt>Total</dt>
            <dd>
              <strong>{formatMoney(totalCents / 100)}</strong>
            </dd>
          </ReviewList>
        </div>
        <div className="sr-actions">
          <button
            type="button"
            className="sr-button"
            onClick={() => {
              setConfirmationToken(null);
              setConfirmation("");
              setStep("edit");
            }}
            disabled={submitting}
          >
            Back to edit
          </button>
          <button
            type="button"
            className="sr-button sr-button-primary"
            onClick={submit}
            disabled={submitting || Boolean(confirmationToken && confirmation !== "CONFIRM")}
          >
            {submitting ? "Creating..." : "Confirm and create order"}
          </button>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <Header
        title="New order"
        subtitle="Your company's customers and products"
        aside={<span className="sr-total">{formatMoney(totalCents / 100)}</span>}
      />
      {formError ? <Notice kind="error">{formError}</Notice> : null}
      {formOptions.truncated ? (
        <Notice>
          Showing the first {formOptions.customers.length} customers and {formOptions.products.length} products.
        </Notice>
      ) : null}

      <div className="sr-panel sr-panel-pad">
        <div className="sr-form">
          <div className="sr-row">
            <FormField label="Customer" htmlFor="customer">
              <select
                id="customer"
                className="sr-select"
                value={customerId}
                onChange={(event) => setCustomerId(event.target.value)}
              >
                {formOptions.customers.map((item) => (
                  <option key={item.customerId} value={item.customerId}>
                    {item.name}
                    {item.city ? ` - ${item.city}` : ""}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Order date" htmlFor="order-date">
              <input
                id="order-date"
                className="sr-input"
                type="date"
                value={orderDate}
                onChange={(event) => setOrderDate(event.target.value)}
              />
            </FormField>
            <FormField label="Status" htmlFor="status">
              <select
                id="status"
                className="sr-select"
                value={status}
                onChange={(event) =>
                  setStatus(event.target.value === "paid" ? "paid" : "pending")
                }
              >
                <option value="pending">Pending</option>
                <option value="paid">Paid</option>
              </select>
            </FormField>
          </div>

          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="sr-label" style={{ marginBottom: 6 }}>
              Order lines
            </legend>
            <div className="sr-lines">
              {lines.map((line, index) => (
                <div className="sr-line" key={line.key}>
                  <FormField label={`Product ${index + 1}`} htmlFor={`product-${line.key}`}>
                    <select
                      id={`product-${line.key}`}
                      className="sr-select"
                      value={line.productId}
                      onChange={(event) =>
                        updateLine(line.key, { productId: event.target.value })
                      }
                    >
                      {formOptions.products.map((product) => (
                        <option key={product.productId} value={product.productId}>
                          {product.name} - {formatMoney(product.catalogPrice)}
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <FormField label="Quantity" htmlFor={`qty-${line.key}`}>
                    <input
                      id={`qty-${line.key}`}
                      className="sr-input"
                      type="number"
                      min={1}
                      max={1000}
                      step={1}
                      value={line.quantity}
                      onChange={(event) =>
                        updateLine(line.key, {
                          quantity: Math.max(
                            1,
                            Math.min(1000, Number(event.target.value) || 1),
                          ),
                        })
                      }
                    />
                  </FormField>
                  <button
                    type="button"
                    className="sr-button sr-button-ghost sr-line-remove"
                    onClick={() => removeLine(line.key)}
                    disabled={lines.length === 1}
                    aria-label={`Remove product line ${index + 1}`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </fieldset>

          <div
            className="sr-actions"
            style={{ padding: 0, borderTop: 0, background: "transparent" }}
          >
            <button type="button" className="sr-button" onClick={addLine}>
              Add another line
            </button>
            <button
              type="button"
              className="sr-button sr-button-primary"
              onClick={review}
            >
              Review order
            </button>
          </div>
        </div>
      </div>
    </Shell>
  );
}
