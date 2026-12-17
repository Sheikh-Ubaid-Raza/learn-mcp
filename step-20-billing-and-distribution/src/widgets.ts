import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  dashboardHtmlGzip,
  orderFormHtmlGzip,
  ordersTableHtmlGzip,
  salesChartHtmlGzip,
  taskStatusHtmlGzip,
  myPlanHtmlGzip,
} from "./widgets/generated.ts";

/**
 * Decodes a gzip+base64 widget document and caches the HTML per isolate. The
 * generated widgets are stored compressed to keep the Worker module small;
 * each one is decompressed only when its resource is first read.
 */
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

const dashboardHtml = lazyWidget(dashboardHtmlGzip);
const taskStatusHtml = lazyWidget(taskStatusHtmlGzip);
const ordersTableHtml = lazyWidget(ordersTableHtmlGzip);
const salesChartHtml = lazyWidget(salesChartHtmlGzip);
const orderFormHtml = lazyWidget(orderFormHtmlGzip);
const myPlanHtml = lazyWidget(myPlanHtmlGzip);

/**
 * The `ui://` resources, one per screen. A tool names one of these in
 * `_meta.ui.resourceUri`, and the host fetches this HTML and renders it in its
 * sandboxed iframe.
 */
export const WIDGET_URIS = {
  dashboard: "ui://stockroom/dashboard.html",
  ordersTable: "ui://stockroom/orders-table.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
  taskStatus: "ui://stockroom/task-status.html",
  myPlan: "ui://stockroom/my-plan.html",
} as const;

export function registerWidgetResources(server: McpServer): void {
  registerAppResource(server, "Stockroom Company Usage", WIDGET_URIS.myPlan,
    { title: "Company usage", description: "Company usage and monthly reset date; billing opens outside the widget." },
    async () => ({ contents: [{ uri: WIDGET_URIS.myPlan, mimeType: RESOURCE_MIME_TYPE, text: await myPlanHtml() }] }));
  registerAppResource(
    server,
    "Stockroom Composable Dashboard",
    WIDGET_URIS.dashboard,
    {
      title: "Sales dashboard",
      description:
        "Composed, intent-driven dashboard built from approved KPI cards, bar charts, tables, reports and the order form. Refresh re-calls compose_dashboard.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.dashboard,
          mimeType: RESOURCE_MIME_TYPE,
          text: await dashboardHtml(),
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Stockroom Report Status",
    WIDGET_URIS.taskStatus,
    {
      title: "Sales report status",
      description: "Shows the current report stage and published sales totals.",
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.taskStatus,
          mimeType: RESOURCE_MIME_TYPE,
          text: await taskStatusHtml(),
        },
      ],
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
          text: await ordersTableHtml(),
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
          text: await salesChartHtml(),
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
          text: await orderFormHtml(),
        },
      ],
    }),
  );
}
