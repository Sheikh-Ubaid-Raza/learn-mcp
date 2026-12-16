import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  orderFormHtml,
  ordersTableHtml,
  salesChartHtml,
  taskStatusHtml,
} from "./widgets/generated.ts";

/**
 * The `ui://` resources, one per screen. A tool names one of these in
 * `_meta.ui.resourceUri`, and the host fetches this HTML and renders it in its
 * sandboxed iframe.
 */
export const WIDGET_URIS = {
  ordersTable: "ui://stockroom/orders-table.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
  taskStatus: "ui://stockroom/task-status.html",
} as const;

export function registerWidgetResources(server: McpServer): void {
  registerAppResource(
    server,
    "Stockroom Report Status",
    WIDGET_URIS.taskStatus,
    { title: "Sales report status", description: "Shows the current report stage and published sales totals." },
    async () => ({
      contents: [{ uri: WIDGET_URIS.taskStatus, mimeType: RESOURCE_MIME_TYPE, text: taskStatusHtml }],
    }),
  );
  registerAppResource(
    server,
    "Stockroom Orders Table",
    WIDGET_URIS.ordersTable,
    {
      title: "Orders table",
      description:
        "Interactive table of the signed-in company's orders, with a next-page button that calls list_orders again.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.ordersTable,
          mimeType: RESOURCE_MIME_TYPE,
          // Self-contained: React and the MCP Apps client are inlined, so the
          // host's default block-all CSP needs no allowlist.
          text: ordersTableHtml,
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Stockroom Sales Chart",
    WIDGET_URIS.salesChart,
    {
      title: "Sales chart",
      description:
        "Interactive bar chart of paid revenue by month, product or customer, with a switch that calls get_sales_summary again.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.salesChart,
          mimeType: RESOURCE_MIME_TYPE,
          text: salesChartHtml,
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Stockroom Order Form",
    WIDGET_URIS.orderForm,
    {
      title: "New order form",
      description:
        "Interactive order form that loads the company's customers and products, reviews the order, and calls create_order when the user confirms.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.orderForm,
          mimeType: RESOURCE_MIME_TYPE,
          text: orderFormHtml,
        },
      ],
    }),
  );
}
