import "./worker-observability";
import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth";
import {
  UpdateCompanyPlaybookInputSchema,
  readCompanyPlaybook,
  updateCompanyPlaybook,
} from "./company-playbook";
import type { QueryExecutor } from "./db";
import type { EmbedderOptions } from "./embeddings";
import {
  GetImportStatusInputSchema,
  ImportInventoryCsvInputSchema,
  buildImportBatches,
  createImportId,
  getImportStatus,
  handleInventoryImportBatch,
  handleInventoryImportDlqBatch,
  insertImportRecord,
  inventoryImportQueueName,
  parseInventoryCsv,
} from "./inventory-imports";
import {
  CreatePurchaseOrderInputSchema,
  GetPurchaseOrderInputSchema,
  InventoryConflictError,
  InventoryTargetNotFoundError,
  ListPurchaseOrdersInputSchema,
  ListStockInputSchema,
  PoActionInputSchema,
  RecordStockMovementInputSchema,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  getInventoryKpis,
  getPurchaseOrder,
  getReorderFormOptions,
  listPurchaseOrders,
  listStock,
  listSuppliers,
  receivePurchaseOrder,
  recordStockMovement,
} from "./inventory-queries";
import {
  traceContextFromSpanContext,
  withQueuePublishSpan,
  withSpan,
} from "./observability";
import {
  renderConsentPage,
  renderInvitationPage,
  renderLoginPage,
  type CompanyOption,
} from "./pages";
import {
  AddSupplierDocumentInputSchema,
  DocumentTooLargeError,
  FindProductsByMeaningInputSchema,
  SearchSupplierTermsInputSchema,
  findProductsByMeaning,
  searchSupplierTerms,
  upsertSupplierDocument,
} from "./policy-search";
import { ConfirmationFields, secureMcp, validTokenClaims } from "./security";
import {
  getReorderReviewGuideText,
  registerStockroomSkills,
} from "./skills";
import {
  createTenantEnvelope,
  resolveTenantContext,
  tenantObjectName,
  type TenantContext,
} from "./tenant";
import { routeTenantDb } from "./tenant-router";
import { UserState, type DraftView } from "./user-state";
import { registerWidgetResources, WIDGET_URIS } from "./widgets.ts";

export { UserState };

interface RequestScope {
  tenant: TenantContext;
  userState: DurableObjectNamespace<UserState>;
  confirmedDraft?: DraftView;
}

const requestStore = new AsyncLocalStorage<RequestScope>();

function getRequestScope(): RequestScope {
  const scope = requestStore.getStore();
  if (!scope) {
    throw new Error("Missing authenticated request scope");
  }
  return scope;
}

function getTenantContext(): TenantContext {
  return getRequestScope().tenant;
}

function recoverableError(message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function okResult(
  text: string,
  structuredContent?: Record<string, unknown>,
): CallToolResult {
  return structuredContent
    ? { content: [{ type: "text" as const, text }], structuredContent }
    : { content: [{ type: "text" as const, text }] };
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

async function withTenantDb<T>(fn: (db: QueryExecutor) => Promise<T>): Promise<T> {
  const tenant = getTenantContext();
  return routeTenantDb(env as unknown as Record<string, unknown>, tenant, fn);
}

function getEmbedderOptions(): EmbedderOptions {
  const e = env as unknown as Record<string, unknown>;
  return {
    ai: e.AI as EmbedderOptions["ai"],
    mode: typeof e.EMBEDDER_MODE === "string" ? e.EMBEDDER_MODE : undefined,
  };
}

function userStateStub() {
  const { tenant, userState } = getRequestScope();
  const id = userState.idFromName(tenantObjectName(tenant, "user"));
  return userState.get(id);
}

function createServer(): McpServer {
  const mcpServer = new McpServer(
    {
      name: "stockroom-inventory",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  registerWidgetResources(mcpServer);
  registerStockroomSkills(mcpServer, getTenantContext, withTenantDb);

// --- Core Inventory & Purchasing Tools ---

registerAppTool(
  mcpServer,
  "list_stock",
  {
    title: "List Stockroom Inventory",
    description:
      "List products and current stock levels (on hand, reserved, available, reorder point, stock status) for the caller's company. Opens the interactive Stock Table screen.",
    inputSchema: ListStockInputSchema.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: WIDGET_URIS.stockTable } },
  },
  async (args) => {
    const tenant = getTenantContext();
    const result = await withTenantDb((db) => listStock(db, args));
    const lowCount = result.items.filter((i) => i.stock_status !== "ok").length;
    return {
      content: [
        {
          type: "text" as const,
          text: `Loaded ${result.items.length} of ${result.total} SKUs (${lowCount} low or out of stock in this view).`,
        },
      ],
      structuredContent: {
        orgId: tenant.orgId,
        total: result.total,
        lowStockOnly: Boolean(args.lowStockOnly),
        items: result.items,
      },
    };
  },
);

mcpServer.registerTool(
  "list_suppliers",
  {
    title: "List Suppliers",
    description: "List active suppliers, lead times, and payment terms for the caller's company.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const suppliers = await withTenantDb((db) => listSuppliers(db));
    const lines = suppliers.map(
      (s) => `- ${s.id}: ${s.name} (lead ${s.lead_time_days}d, ${s.payment_terms})`,
    );
    return {
      content: [
        {
          type: "text" as const,
          text: suppliers.length
            ? `Suppliers (${suppliers.length}):\n${lines.join("\n")}`
            : "No suppliers found for this company.",
        },
      ],
      structuredContent: { suppliers },
    };
  },
);

mcpServer.registerTool(
  "record_stock_movement",
  {
    title: "Record Stock Movement",
    description:
      "Record a stock receipt, adjustment, sale, or return for a SKU and atomically update on_hand quantity.",
    inputSchema: {
      ...RecordStockMovementInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  async (args) => {
    const tenant = getTenantContext();
    try {
      const res = await withTenantDb((db) =>
        recordStockMovement(db, tenant.orgId, tenant.userId, args),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Recorded ${args.movementType} (${args.quantityDelta > 0 ? "+" : ""}${args.quantityDelta}) for ${res.sku}: ${res.previousOnHand} -> ${res.newOnHand}.`,
          },
        ],
        structuredContent: res,
      };
    } catch (err) {
      if (
        err instanceof InventoryTargetNotFoundError ||
        err instanceof InventoryConflictError
      ) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

registerAppTool(
  mcpServer,
  "open_reorder_form",
  {
    title: "Open Reorder Form",
    description:
      "Open the interactive Reorder Form screen preloaded with the company's suppliers and SKUs so staff can stage a purchase order.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: WIDGET_URIS.reorderForm } },
  },
  async () => {
    const tenant = getTenantContext();
    const options = await withTenantDb((db) => getReorderFormOptions(db));
    return {
      content: [
        {
          type: "text" as const,
          text: `Loaded ${options.suppliers.length} suppliers and ${options.products.length} products into the Reorder Form.`,
        },
      ],
      structuredContent: {
        orgId: tenant.orgId,
        ...options,
      },
    };
  },
);

registerAppTool(
  mcpServer,
  "list_purchase_orders",
  {
    title: "List Purchase Orders",
    description:
      "List purchase orders for the caller's company, optionally filtered by status or supplier. Opens the Purchase Order Card screen.",
    inputSchema: ListPurchaseOrdersInputSchema.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: WIDGET_URIS.poCard } },
  },
  async (args) => {
    const tenant = getTenantContext();
    const result = await withTenantDb((db) => listPurchaseOrders(db, args));
    return {
      content: [
        {
          type: "text" as const,
          text: `Found ${result.total} purchase orders (${result.orders.length} shown).`,
        },
      ],
      structuredContent: {
        orgId: tenant.orgId,
        orders: result.orders,
        total: result.total,
      },
    };
  },
);

registerAppTool(
  mcpServer,
  "get_purchase_order",
  {
    title: "Get Purchase Order",
    description:
      "Fetch full details and line items for one purchase order. Opens the Purchase Order Card screen.",
    inputSchema: GetPurchaseOrderInputSchema.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: WIDGET_URIS.poCard } },
  },
  async (args) => {
    const tenant = getTenantContext();
    try {
      const detail = await withTenantDb((db) => getPurchaseOrder(db, args.poId));
      return {
        content: [
          {
            type: "text" as const,
            text: `PO ${detail.order.id} (${detail.order.supplier_name}) is ${detail.order.status}, total ${formatUsd(detail.order.total_cents)}.`,
          },
        ],
        structuredContent: {
          orgId: tenant.orgId,
          ...detail,
        },
      };
    } catch (err) {
      if (err instanceof InventoryTargetNotFoundError) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

registerAppTool(
  mcpServer,
  "create_purchase_order",
  {
    title: "Create Purchase Order",
    description:
      "Create and submit a purchase order for one supplier and one or more SKUs in the caller's company. Opens the Purchase Order Card screen.",
    inputSchema: {
      ...CreatePurchaseOrderInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: { ui: { resourceUri: WIDGET_URIS.poCard } },
  },
  async (args) => {
    const tenant = getTenantContext();
    try {
      const detail = await withTenantDb((db) =>
        createPurchaseOrder(db, tenant.orgId, tenant.userId, args),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Created PO ${detail.order.id} for ${detail.order.supplier_name} (${detail.items.length} lines, ${formatUsd(detail.order.total_cents)}).`,
          },
        ],
        structuredContent: {
          orgId: tenant.orgId,
          ...detail,
        },
      };
    } catch (err) {
      if (err instanceof InventoryTargetNotFoundError) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

registerAppTool(
  mcpServer,
  "approve_purchase_order",
  {
    title: "Approve Purchase Order",
    description:
      "Manager/owner only: approve a submitted purchase order so stock can be received.",
    inputSchema: {
      ...PoActionInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: { ui: { resourceUri: WIDGET_URIS.poCard } },
  },
  async (args) => {
    const tenant = getTenantContext();
    try {
      const detail = await withTenantDb((db) =>
        approvePurchaseOrder(db, tenant.userId, args.poId),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Approved PO ${detail.order.id} (${formatUsd(detail.order.total_cents)}).`,
          },
        ],
        structuredContent: { orgId: tenant.orgId, ...detail },
      };
    } catch (err) {
      if (
        err instanceof InventoryTargetNotFoundError ||
        err instanceof InventoryConflictError
      ) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

registerAppTool(
  mcpServer,
  "receive_purchase_order",
  {
    title: "Receive Purchase Order",
    description:
      "Mark an approved purchase order as received and atomically increment product on_hand quantities.",
    inputSchema: {
      ...PoActionInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: { ui: { resourceUri: WIDGET_URIS.poCard } },
  },
  async (args) => {
    const tenant = getTenantContext();
    try {
      const detail = await withTenantDb((db) =>
        receivePurchaseOrder(db, tenant.orgId, tenant.userId, args.poId),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Received PO ${detail.order.id}; updated stock for ${detail.items.length} line item(s).`,
          },
        ],
        structuredContent: { orgId: tenant.orgId, ...detail },
      };
    } catch (err) {
      if (
        err instanceof InventoryTargetNotFoundError ||
        err instanceof InventoryConflictError
      ) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

registerAppTool(
  mcpServer,
  "cancel_purchase_order",
  {
    title: "Cancel Purchase Order",
    description: "Manager/owner only: permanently cancel a draft or submitted purchase order.",
    inputSchema: {
      ...PoActionInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: { ui: { resourceUri: WIDGET_URIS.poCard } },
  },
  async (args) => {
    const tenant = getTenantContext();
    try {
      const detail = await withTenantDb((db) => cancelPurchaseOrder(db, args.poId));
      return {
        content: [{ type: "text" as const, text: `Cancelled PO ${detail.order.id}.` }],
        structuredContent: { orgId: tenant.orgId, ...detail },
      };
    } catch (err) {
      if (
        err instanceof InventoryTargetNotFoundError ||
        err instanceof InventoryConflictError
      ) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

registerAppTool(
  mcpServer,
  "get_inventory_kpis",
  {
    title: "Get Inventory KPIs",
    description:
      "Show inventory value, low-stock and out-of-stock counts, open purchase-order spend, and category breakdown. Opens the KPI Dashboard screen.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: WIDGET_URIS.kpiDashboard } },
  },
  async () => {
    const tenant = getTenantContext();
    const kpis = await withTenantDb((db) => getInventoryKpis(db));
    return {
      content: [
        {
          type: "text" as const,
          text: `Inventory KPIs: ${kpis.totalSkus} SKUs, ${formatUsd(kpis.totalInventoryValueCents)} value, ${kpis.lowStockCount} low-stock, ${kpis.openPoCount} open POs (${formatUsd(kpis.openPoValueCents)}).`,
        },
      ],
      structuredContent: {
        orgId: tenant.orgId,
        ...kpis,
      },
    };
  },
);

// --- Company & Member Management (D1 / Better Auth) ---

mcpServer.registerTool(
  "list_my_companies",
  {
    title: "List My Companies",
    description: "List the companies the signed-in user belongs to and their active role.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const tenant = getTenantContext();
    const rows = await env.DB.prepare(
      `SELECT o.id, o.name, o.slug, m.role
       FROM organization o
       JOIN member m ON m.organizationId = o.id
       WHERE m.userId = ?
       ORDER BY o.name ASC`,
    )
      .bind(tenant.userId)
      .all<{ id: string; name: string; slug: string; role: string }>();

    const companies = rows.results ?? [];
    return {
      content: [
        {
          type: "text" as const,
          text: companies
            .map((c) => `- ${c.name} (${c.id}): role ${c.role}${c.id === tenant.orgId ? " [active]" : ""}`)
            .join("\n"),
        },
      ],
      structuredContent: { activeOrgId: tenant.orgId, companies },
    };
  },
);

mcpServer.registerTool(
  "list_company_members",
  {
    title: "List Company Members",
    description: "Manager/owner only: list members and roles in the active company.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const tenant = getTenantContext();
    const rows = await env.DB.prepare(
      `SELECT m.id, m.userId, u.email, u.name, m.role
       FROM member m
       JOIN user u ON u.id = m.userId
       WHERE m.organizationId = ?
       ORDER BY m.createdAt ASC`,
    )
      .bind(tenant.orgId)
      .all<{ id: string; userId: string; email: string; name: string; role: string }>();
    const members = rows.results ?? [];
    return {
      content: [
        {
          type: "text" as const,
          text: members.map((m) => `- ${m.name} (${m.email}): ${m.role}`).join("\n"),
        },
      ],
      structuredContent: { members },
    };
  },
);

mcpServer.registerTool(
  "invite_member",
  {
    title: "Invite Company Member",
    description: "Manager/owner only: create a pending invitation for a staff member or manager.",
    inputSchema: {
      email: z.string().email().max(160),
      role: z.enum(["member", "admin"]).default("member"),
      ...ConfirmationFields,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (args) => {
    const tenant = getTenantContext();
    const invId = `inv_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const expiresAt = now + 7 * 24 * 60 * 60 * 1000;
    await env.DB.prepare(
      `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
      .bind(invId, tenant.orgId, args.email.toLowerCase(), args.role, expiresAt, now, tenant.userId)
      .run();

    return {
      content: [
        {
          type: "text" as const,
          text: `Created invitation ${invId} for ${args.email} as ${args.role}.`,
        },
      ],
      structuredContent: { invitationId: invId, email: args.email, role: args.role },
    };
  },
);

mcpServer.registerTool(
  "remove_member",
  {
    title: "Remove Company Member",
    description: "Manager/owner only: revoke a member's access to the active company.",
    inputSchema: {
      memberUserId: z.string().trim().min(1).max(80),
      ...ConfirmationFields,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  async (args) => {
    const tenant = getTenantContext();
    if (args.memberUserId === tenant.userId) {
      return recoverableError("You cannot remove your own membership.");
    }
    const del = await env.DB.prepare(
      `DELETE FROM member WHERE organizationId = ? AND userId = ?`,
    )
      .bind(tenant.orgId, args.memberUserId)
      .run();
    if (del.meta.changes === 0) {
      return recoverableError(`Member "${args.memberUserId}" not found in this company.`);
    }
    await env.DB.prepare(
      `UPDATE session SET activeOrganizationId = NULL WHERE userId = ? AND activeOrganizationId = ?`,
    )
      .bind(args.memberUserId, tenant.orgId)
      .run();
    return {
      content: [{ type: "text" as const, text: `Removed member ${args.memberUserId} from the company.` }],
      structuredContent: { removedUserId: args.memberUserId },
    };
  },
);

// --- Extra 1: Semantic Search (pgvector) ---

mcpServer.registerTool(
  "search_supplier_terms",
  {
    title: "Search Supplier Terms & Policies",
    description:
      "Search this company's supplier terms, return policies, and catalog specifications by meaning. Returns exact document + line citations, or abstains when no passage meets the similarity threshold.",
    inputSchema: SearchSupplierTermsInputSchema.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async (args) => {
    const result = await withTenantDb((db) =>
      searchSupplierTerms(db, args, getEmbedderOptions()),
    );
    if (result.abstained) {
      return {
        content: [{ type: "text" as const, text: result.reason ?? "Abstained: no matching document passage." }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
    const lines = result.citations.map(
      (c) => `[${c.citation} | sim=${c.similarity}]\n${c.passageText}`,
    );
    return {
      content: [{ type: "text" as const, text: lines.join("\n\n") }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  },
);

mcpServer.registerTool(
  "find_products_by_meaning",
  {
    title: "Find Products by Meaning",
    description:
      "Find SKUs in this company's catalog using natural-language descriptions (for example 'waterproof shipping labels' or 'backup barcode scanner').",
    inputSchema: FindProductsByMeaningInputSchema.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async (args) => {
    const matches = await withTenantDb((db) =>
      findProductsByMeaning(db, args, getEmbedderOptions()),
    );
    return {
      content: [
        {
          type: "text" as const,
          text: matches.length
            ? matches
                .map(
                  (m) =>
                    `- ${m.sku} (${m.name}): avail ${m.available}, ${formatUsd(m.unitCostCents)}, sim=${m.similarity}`,
                )
                .join("\n")
            : "No embedded products found for this company yet.",
        },
      ],
      structuredContent: { matches },
    };
  },
);

mcpServer.registerTool(
  "add_supplier_document",
  {
    title: "Add Supplier Terms or Catalog Document",
    description:
      "Manager/owner only: store or update a bounded supplier terms, return policy, or catalog document and embed new passages (reusing unchanged passage embeddings).",
    inputSchema: {
      ...AddSupplierDocumentInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (args) => {
    const tenant = getTenantContext();
    try {
      const res = await withTenantDb((db) =>
        upsertSupplierDocument(db, tenant.orgId, args, getEmbedderOptions()),
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `Stored document "${res.documentId}" (${res.passageCount} passages: ${res.embeddedCount} embedded, ${res.reusedCount} reused).`,
          },
        ],
        structuredContent: res,
      };
    } catch (err) {
      if (err instanceof DocumentTooLargeError) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

// --- Extra 2: Skills over MCP + Plain-Tool Fallbacks ---

mcpServer.registerTool(
  "get_reorder_review_guide",
  {
    title: "Get Weekly Reorder Review Guide (Fallback)",
    description:
      "Plain-tool fallback for clients without Skills over MCP support: returns the weekly-reorder-review procedure and summary template.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => ({
    content: [{ type: "text" as const, text: getReorderReviewGuideText() }],
  }),
);

mcpServer.registerTool(
  "get_company_playbook",
  {
    title: "Get Company Inventory Playbook (Fallback)",
    description:
      "Plain-tool fallback for clients without Skills over MCP support: returns this company's reorder policy, approval rules, and lead-time buffer.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const tenant = getTenantContext();
    const playbook = await withTenantDb((db) =>
      readCompanyPlaybook(db, tenant.orgId),
    );
    return {
      content: [
        {
          type: "text" as const,
          text: `Company Playbook (${playbook.orgId}):\n- Lead buffer: ${playbook.preferredLeadBufferDays}d\n- Reorder policy: ${playbook.reorderPolicy}\n- Approvers: ${playbook.approversNote}`,
        },
      ],
      structuredContent: playbook as unknown as Record<string, unknown>,
    };
  },
);

mcpServer.registerTool(
  "update_company_playbook",
  {
    title: "Update Company Playbook",
    description:
      "Manager/owner only: update this company's tenant-private reorder policy, approval rules, or lead-time buffer.",
    inputSchema: {
      ...UpdateCompanyPlaybookInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (args) => {
    const tenant = getTenantContext();
    const updated = await withTenantDb((db) =>
      updateCompanyPlaybook(db, tenant, args),
    );
    return {
      content: [{ type: "text" as const, text: "Updated company inventory playbook." }],
      structuredContent: updated as unknown as Record<string, unknown>,
    };
  },
);

// --- Extra 3: Consistent Per-User State (Durable Object PO Drafts) ---

mcpServer.registerTool(
  "add_to_po_draft",
  {
    title: "Add Items to PO Draft",
    description:
      "Stage supplier, notes, and SKU quantities into the caller's persistent per-user PO draft (SQLite Durable Object) across multiple messages.",
    inputSchema: {
      supplierId: z.string().trim().min(1).max(80).optional(),
      notes: z.string().trim().max(400).optional(),
      items: z
        .array(
          z.object({
            productId: z.string().trim().min(1).max(80),
            quantity: z.number().int().min(1).max(10_000),
          }),
        )
        .max(25)
        .default([]),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (args) => {
    try {
      const view = await userStateStub().addToDraft(args);
      return {
        content: [
          {
            type: "text" as const,
            text: `PO draft updated: ${view.itemCount} line(s), ${view.totalUnits} total units. Ready to submit: ${view.readyToSubmit}.`,
          },
        ],
        structuredContent: view as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return recoverableError(
        err instanceof Error ? err.message : "Could not update PO draft.",
      );
    }
  },
);

mcpServer.registerTool(
  "view_po_draft",
  {
    title: "View PO Draft",
    description: "Inspect the caller's current purchase-order draft and any missing fields.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const view = await userStateStub().getDraft();
    return {
      content: [
        {
          type: "text" as const,
          text: view.exists
            ? `Draft ${view.draft?.draftId}: ${view.itemCount} line(s), ${view.totalUnits} units. Missing: ${view.missing.join(", ") || "none"}.`
            : "No active PO draft. Call add_to_po_draft or open_reorder_form to start one.",
        },
      ],
      structuredContent: view as unknown as Record<string, unknown>,
    };
  },
);

mcpServer.registerTool(
  "clear_po_draft",
  {
    title: "Clear PO Draft",
    description: "Permanently discard the caller's current PO draft.",
    inputSchema: { ...ConfirmationFields },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  async () => {
    const scope = getRequestScope();
    const cleared = await userStateStub().clearDraftIfUnchanged(
      scope.confirmedDraft?.draft ?? null,
    );
    return {
      content: [
        {
          type: "text" as const,
          text: cleared
            ? "PO draft cleared."
            : "Draft was already empty or changed before confirmation.",
        },
      ],
      structuredContent: { cleared },
    };
  },
);

registerAppTool(
  mcpServer,
  "submit_po_draft",
  {
    title: "Submit PO Draft",
    description:
      "Atomically submit the caller's current PO draft as a company purchase order in Neon and clear the draft. Opens the Purchase Order Card screen.",
    inputSchema: { ...ConfirmationFields },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: WIDGET_URIS.poCard } },
  },
  async () => {
    const scope = getRequestScope();
    const draft = scope.confirmedDraft?.draft ?? (await userStateStub().getDraft()).draft;
    if (!draft || !draft.supplierId || draft.items.length === 0) {
      return recoverableError(
        "PO draft is incomplete. Add a supplierId and at least one item before submitting.",
      );
    }

    try {
      const detail = await withTenantDb((db) =>
        createPurchaseOrder(
          db,
          scope.tenant.orgId,
          scope.tenant.userId,
          {
            supplierId: draft.supplierId!,
            notes: draft.notes,
            items: draft.items,
          },
          draft.draftId,
        ),
      );
      await userStateStub().clearDraftIfUnchanged(draft);
      return {
        content: [
          {
            type: "text" as const,
            text: `Submitted PO ${detail.order.id} (${formatUsd(detail.order.total_cents)}) and cleared draft.`,
          },
        ],
        structuredContent: { orgId: scope.tenant.orgId, ...detail },
      };
    } catch (err) {
      if (err instanceof InventoryTargetNotFoundError) {
        return recoverableError(err.message);
      }
      throw err;
    }
  },
);

// --- Extra 4: Bounded Background CSV Imports (Queues) ---

mcpServer.registerTool(
  "import_inventory_csv",
  {
    title: "Import Inventory CSV",
    description:
      "Queue a bounded CSV import (max 50 rows / 64 KB) for 'stock_counts' (sku,on_hand,notes) or 'supplier_prices' (sku,unit_cost_cents). Reports failed rows.",
    inputSchema: {
      ...ImportInventoryCsvInputSchema.shape,
      ...ConfirmationFields,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (args) => {
    const tenant = getTenantContext();
    let parsed: ReturnType<typeof parseInventoryCsv>;
    try {
      parsed = parseInventoryCsv(args.importType, args.csv);
    } catch (err) {
      return recoverableError(
        err instanceof Error ? err.message : "Invalid CSV format.",
      );
    }

    const importId = createImportId();
    const batches = buildImportBatches(
      importId,
      args.importType,
      createTenantEnvelope(tenant),
      parsed.valid,
    );

    await withTenantDb((db) =>
      insertImportRecord(
        db,
        tenant.orgId,
        tenant.userId,
        importId,
        args.importType,
        parsed.totalRows,
        parsed.invalid,
        batches.length,
      ),
    );

    if (batches.length > 0) {
      const queueName = inventoryImportQueueName(env as unknown as Record<string, unknown>);
      await withQueuePublishSpan(queueName, { batchCount: batches.length }, async () => {
        for (const batch of batches) {
          await env.INVENTORY_IMPORTS.send(batch);
        }
      });
    }

    return {
      content: [
        {
          type: "text" as const,
          text: `Import ${importId} queued: ${parsed.valid.length} valid row(s) in ${batches.length} batch(es), ${parsed.invalid.length} pre-validation error(s). Call get_import_status to inspect progress.`,
        },
      ],
      structuredContent: {
        importId,
        totalRows: parsed.totalRows,
        queuedRows: parsed.valid.length,
        preFailedRows: parsed.invalid.length,
        errors: parsed.invalid,
      },
    };
  },
);

mcpServer.registerTool(
  "get_import_status",
  {
    title: "Get CSV Import Status",
    description:
      "Check the progress, succeeded count, and failed-row details of a queued CSV inventory import.",
    inputSchema: GetImportStatusInputSchema.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async (args) => {
    const status = await withTenantDb((db) => getImportStatus(db, args.importId));
    if (!status) {
      return recoverableError(`Import "${args.importId}" was not found in this company.`);
    }
    return {
      content: [
        {
          type: "text" as const,
          text: `Import ${status.id} (${status.importType}): ${status.status} — ${status.processedRows}/${status.totalRows} processed (${status.succeededRows} succeeded, ${status.failedRows} failed).`,
        },
      ],
      structuredContent: status as unknown as Record<string, unknown>,
    };
  },
);

  return mcpServer;
}

const baseMcpHandler = createMcpHandler(() => createServer(), { route: "/mcp" });

function authConfig() {
  return {
    DB: env.DB,
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL,
  };
}

function originFromUrl(raw: string): string {
  return new URL(raw).origin;
}

export default {
  async fetch(request: Request, envArg: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(authConfig());

    return withSpan(
      "http.request",
      {
        "http.request.method": request.method,
        "url.path": url.pathname,
      },
      async (span) => {
        if (url.pathname === "/health") {
          return Response.json({ ok: true, service: "stockroom-inventory" });
        }

        if (
          url.pathname.startsWith("/.well-known/") ||
          url.pathname.startsWith("/api/auth")
        ) {
          return auth.handler(request);
        }

        if (url.pathname === "/login") {
          return new Response(renderLoginPage(), {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }

        if (url.pathname === "/consent") {
          const session = await auth.api
            .getSession({ headers: request.headers })
            .catch(() => null);
          let companies: CompanyOption[] = [];
          let activeOrgId: string | null = null;

          if (session?.user?.id) {
            const rows = await envArg.DB.prepare(
              `SELECT o.id AS orgId, o.name AS name, m.role AS role
               FROM member m
               JOIN organization o ON o.id = m.organizationId
               WHERE m.userId = ?
               ORDER BY m.createdAt ASC`,
            )
              .bind(session.user.id)
              .all<CompanyOption>();
            companies = rows.results ?? [];
            activeOrgId =
              (session.session as { activeOrganizationId?: string | null })
                ?.activeOrganizationId ?? null;
          }

          return new Response(
            renderConsentPage(url.searchParams, companies, activeOrgId),
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }

        if (url.pathname === "/api/company/select" && request.method === "POST") {
          const session = await auth.api
            .getSession({ headers: request.headers })
            .catch(() => null);
          if (!session?.user?.id || !session?.session?.id) {
            return Response.json({ error: "Sign in required." }, { status: 401 });
          }
          const body = (await request.json().catch(() => ({}))) as { orgId?: unknown };
          const orgId = typeof body.orgId === "string" ? body.orgId.trim() : "";
          if (!orgId) {
            return Response.json({ error: "orgId is required." }, { status: 400 });
          }
          const membership = await envArg.DB.prepare(
            `SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`,
          )
            .bind(orgId, session.user.id)
            .first<{ role: string }>();
          if (!membership) {
            return Response.json(
              { error: "Forbidden: you are not a member of that company." },
              { status: 403 },
            );
          }
          await envArg.DB.prepare(
            `UPDATE session SET activeOrganizationId = ?, updatedAt = ? WHERE id = ? AND userId = ?`,
          )
            .bind(orgId, Date.now(), session.session.id, session.user.id)
            .run();
          return Response.json({ ok: true, orgId }, { status: 200 });
        }

        if (url.pathname === "/invite") {
          const invitationId = url.searchParams.get("token") ?? url.searchParams.get("id") ?? "";
          return new Response(
            renderInvitationPage({
              invitationId,
              ...(invitationId ? {} : { errorMessage: "Missing invitation id." }),
            }),
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }

        if (url.pathname === "/invitations/accept") {
          const session = await auth.api
            .getSession({ headers: request.headers })
            .catch(() => null);
          const invitationId = url.searchParams.get("id")?.trim() ?? "";

          if (request.method === "POST") {
            if (!session?.user?.id || !session?.session?.id) {
              return Response.json({ error: "Sign in required." }, { status: 401 });
            }
            const body = (await request.json().catch(() => ({}))) as { invitationId?: unknown };
            const invId =
              typeof body.invitationId === "string" && body.invitationId.trim()
                ? body.invitationId.trim()
                : invitationId;
            if (!invId) {
              return Response.json({ error: "invitationId is required." }, { status: 400 });
            }
            const inv = await envArg.DB.prepare(
              `SELECT id, organizationId, email, role, status, expiresAt
               FROM invitation WHERE id = ? LIMIT 1`,
            )
              .bind(invId)
              .first<{
                id: string;
                organizationId: string;
                email: string;
                role: string | null;
                status: string;
                expiresAt: number;
              }>();
            if (!inv) return Response.json({ error: "Invitation not found." }, { status: 404 });
            if (inv.status !== "pending") {
              return Response.json({ error: `Invitation is already ${inv.status}.` }, { status: 409 });
            }
            if (inv.expiresAt < Date.now()) {
              return Response.json({ error: "Invitation has expired." }, { status: 410 });
            }
            if (inv.email.toLowerCase() !== session.user.email.toLowerCase()) {
              return Response.json(
                { error: "Forbidden: signed-in email does not match the invitation email." },
                { status: 403 },
              );
            }
            const now = Date.now();
            const memberId = `mem_${crypto.randomUUID().slice(0, 12)}`;
            await envArg.DB.batch([
              envArg.DB.prepare(
                `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
              ).bind(memberId, inv.organizationId, session.user.id, inv.role ?? "member", now),
              envArg.DB.prepare(`UPDATE invitation SET status = 'accepted' WHERE id = ?`).bind(inv.id),
              envArg.DB.prepare(
                `UPDATE session SET activeOrganizationId = ?, updatedAt = ? WHERE id = ? AND userId = ?`,
              ).bind(inv.organizationId, now, session.session.id, session.user.id),
            ]);
            return Response.json({ ok: true, orgId: inv.organizationId }, { status: 200 });
          }

          return new Response(
            renderInvitationPage({
              invitationId,
              signedInEmail: session?.user?.email ?? null,
              ...(invitationId ? {} : { errorMessage: "Missing invitation id." }),
            }),
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }

        if (url.pathname === "/mcp") {
          const resource = `${envArg.BETTER_AUTH_URL.replace(/\/+$/, "")}/mcp`;
          const protectedHandler = requireMcpAuth(
            auth,
            async (req, claims) => {
              const claimsRecord = claims as Record<string, unknown>;
              if (!validTokenClaims(claimsRecord, originFromUrl(envArg.BETTER_AUTH_URL))) {
                return Response.json(
                  { error: "invalid_token", error_description: "Token issuer, audience, or expiry invalid." },
                  {
                    status: 401,
                    headers: {
                      "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${envArg.BETTER_AUTH_URL}/.well-known/oauth-protected-resource"`,
                    },
                  },
                );
              }

              const traceCtx = traceContextFromSpanContext(span.spanContext());
              const requestId = traceCtx?.traceId ?? crypto.randomUUID();
              const tenantRes = await resolveTenantContext(envArg.DB, claimsRecord, requestId);
              if (!tenantRes.ok) {
                return Response.json(
                  { error: "forbidden", error_description: tenantRes.message },
                  { status: tenantRes.status },
                );
              }

              return requestStore.run(
                {
                  tenant: tenantRes.context,
                  userState: ctx.exports.UserState,
                },
                () =>
                  secureMcp(
                    req,
                    claimsRecord,
                    tenantRes.context,
                    envArg,
                    ctx.exports.UserState,
                    (securedReq, confirmedDraft) =>
                      requestStore.run(
                        { ...getRequestScope(), confirmedDraft },
                        () => baseMcpHandler(securedReq, envArg, ctx),
                      ),
                  ),
              );
            },
            { resource },
          );
          return protectedHandler(request);
        }

        return new Response("Not Found", { status: 404 });
      },
    );
  },

  async queue(batch: MessageBatch<unknown>, envArg: Env): Promise<void> {
    const dlqName =
      typeof envArg.IMPORT_DLQ_NAME === "string" && envArg.IMPORT_DLQ_NAME
        ? envArg.IMPORT_DLQ_NAME
        : "learn-mcp-step-21-inventory-imports-dlq";

    if (batch.queue === dlqName) {
      await handleInventoryImportDlqBatch(batch as MessageBatch<never>, envArg);
      return;
    }
    await handleInventoryImportBatch(batch as MessageBatch<never>, envArg);
  },
};
