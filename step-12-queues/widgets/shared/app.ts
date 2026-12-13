import { useRef } from "react";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

interface WidgetHandlers {
  onToolResult?: (result: CallToolResult) => void;
  onToolInput?: (args: Record<string, unknown>) => void;
}

/**
 * One connection helper for every Stockroom widget.
 *
 * `useApp` performs the standard `ui/initialize` handshake with the host and
 * `useHostStyles` copies the host's theme variables onto the widget, so the
 * same bundle works in Claude, ChatGPT and any other compliant host.
 *
 * Handlers live in a ref so the first-render connection callback always calls
 * the latest closures.
 */
export function useStockroomApp(name: string, handlers: WidgetHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const state = useApp({
    appInfo: { name, version: "0.1.0" },
    capabilities: {},
    onAppCreated: (app) => {
      app.ontoolresult = (result) => {
        handlersRef.current.onToolResult?.(result);
      };
      app.ontoolinput = (params) => {
        handlersRef.current.onToolInput?.(
          (params.arguments ?? {}) as Record<string, unknown>,
        );
      };
    },
  });

  useHostStyles(state.app, state.app?.getHostContext());

  return state;
}

export function formatMoney(value: string | number): string {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) {
    return String(value);
  }
  return n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return value;
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
