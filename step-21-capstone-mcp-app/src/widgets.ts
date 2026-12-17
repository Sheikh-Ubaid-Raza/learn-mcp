import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  kpiDashboardHtmlGzip,
  poCardHtmlGzip,
  reorderFormHtmlGzip,
  stockTableHtmlGzip,
} from "./widgets/generated.ts";

function lazyWidget(encoded: string): () => Promise<string> {
  let cached: Promise<string> | undefined;
  return () => {
    cached ??= (async () => {
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) {
        bytes[index] = binary.charCodeAt(index);
      }
      const stream = new Response(bytes).body!.pipeThrough(
        new DecompressionStream("gzip"),
      );
      return new Response(stream).text();
    })();
    return cached;
  };
}

const stockTableHtml = lazyWidget(stockTableHtmlGzip);
const reorderFormHtml = lazyWidget(reorderFormHtmlGzip);
const poCardHtml = lazyWidget(poCardHtmlGzip);
const kpiDashboardHtml = lazyWidget(kpiDashboardHtmlGzip);

export const WIDGET_URIS = {
  stockTable: "ui://stockroom/stock-table.html",
  reorderForm: "ui://stockroom/reorder-form.html",
  poCard: "ui://stockroom/po-card.html",
  kpiDashboard: "ui://stockroom/kpi-dashboard.html",
} as const;

export function registerWidgetResources(server: McpServer): void {
  registerAppResource(
    server,
    "Stockroom Stock Table",
    WIDGET_URIS.stockTable,
    {
      title: "Stockroom stock levels",
      description: "Filterable table of SKUs, on-hand/available quantities, reorder points, and stock status.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.stockTable,
          mimeType: RESOURCE_MIME_TYPE,
          text: await stockTableHtml(),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Stockroom Reorder Form",
    WIDGET_URIS.reorderForm,
    {
      title: "Stockroom reorder form",
      description: "Interactive purchase-order draft/creation form preloaded with company suppliers and SKUs.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.reorderForm,
          mimeType: RESOURCE_MIME_TYPE,
          text: await reorderFormHtml(),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Stockroom Purchase Order Card",
    WIDGET_URIS.poCard,
    {
      title: "Stockroom purchase order card",
      description: "Purchase order summary, line items, status badge, and totals.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.poCard,
          mimeType: RESOURCE_MIME_TYPE,
          text: await poCardHtml(),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Stockroom KPI Dashboard",
    WIDGET_URIS.kpiDashboard,
    {
      title: "Stockroom inventory KPI dashboard",
      description: "Executive KPI cards for inventory value, low-stock alerts, open PO spend, and category breakdown.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.kpiDashboard,
          mimeType: RESOURCE_MIME_TYPE,
          text: await kpiDashboardHtml(),
        },
      ],
    }),
  );
}
