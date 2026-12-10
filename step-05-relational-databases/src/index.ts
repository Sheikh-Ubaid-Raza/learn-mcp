import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { createAuth } from "./auth";
import { withPgClient, type QueryExecutor } from "./db";
import { renderConsentPage, renderLoginPage } from "./pages";
import {
  BusinessQuestionSchema,
  CompareScenarioSchema,
  describeNormalizedSchema,
  runBusinessQuestion,
  runCompareDesigns,
} from "./sales-queries";

interface CallerContext {
  userId: string;
  orgId: string;
  role: string;
}

const callerStore = new AsyncLocalStorage<CallerContext>();

function getCallerContext(): CallerContext {
  const ctx = callerStore.getStore();
  if (!ctx) {
    throw new Error("Missing authenticated caller context");
  }
  return ctx;
}

function recoverableError(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

const DescribeSchemaInput = z.object({});

const AnswerBusinessQuestionInput = z.object({
  question: BusinessQuestionSchema.describe(
    "Named business question to answer using a fixed, parameterized SQL query scoped to your company: " +
      "monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, " +
      "average_order_value, repeat_customers, order_status_breakdown, price_drift_check, or recent_orders.",
  ),
});

const CompareDesignsInput = z.object({
  scenario: CompareScenarioSchema.describe(
    "Comparison scenario to run against both the unnormalized staging.flat_sales spreadsheet and the 3NF tables: " +
      "customer_cities (update anomaly), product_prices (catalog vs sale price), " +
      "multi_product_cells (1NF violation), or category_revenue (aggregation accuracy).",
  ),
});

const ListCompanyMembersInput = z.object({});

export function createServer(
  caller: CallerContext,
  overrideDb?: QueryExecutor,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  async function withSalesDb<T>(
    fn: (db: QueryExecutor) => Promise<T>,
  ): Promise<T> {
    if (overrideDb) {
      return fn(overrideDb);
    }
    return withPgClient(env.DATABASE_URL ?? "", fn);
  }

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Inspect the normalized 3NF sales database schema in Neon Postgres (tables, columns, primary keys, and foreign keys) without sample rows. Use this when asked how the database is structured, how tables relate, or why normal forms and org_id composite keys are used.",
      inputSchema: DescribeSchemaInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const schema = await withSalesDb((db) => describeNormalizedSchema(db));
        const summary = schema.tables
          .map(
            (t) =>
              `- ${t.table} (PK: ${t.primaryKey.join(", ")}) — ${t.columns.length} columns, ${t.foreignKeys.length} FK(s)`,
          )
          .join("\n");

        return {
          content: [
            {
              type: "text",
              text: `Normalized 3NF Sales Schema (${schema.tables.length} tables):\n${summary}`,
            },
          ],
          structuredContent: schema as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return recoverableError(
          `Database error while describing schema: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Business Question",
      description:
        "Answer one of ten pre-reviewed, parameterized Stockroom sales questions (monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, repeat_customers, order_status_breakdown, price_drift_check, recent_orders) strictly scoped to the signed-in user's company. Never accepts raw SQL.",
      inputSchema: AnswerBusinessQuestionInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      try {
        const result = await withSalesDb((db) =>
          runBusinessQuestion(db, caller.orgId, question),
        );

        const textLines = [
          `${result.question}: ${result.description}`,
          `Company: ${result.orgId} | Rows: ${result.rowCount}`,
        ];
        if (result.hint) {
          textLines.push(result.hint);
        } else {
          for (const row of result.rows) {
            textLines.push(`- ${JSON.stringify(row)}`);
          }
        }

        return {
          content: [{ type: "text", text: textLines.join("\n") }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return recoverableError(
          `Database error while running "${question}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs 3NF Designs",
      description:
        "Run a comparison scenario against both the messy staging.flat_sales spreadsheet and the normalized 3NF tables to demonstrate data anomalies (customer_cities update anomaly, product_prices drift, multi_product_cells 1NF violation, category_revenue aggregation error).",
      inputSchema: CompareDesignsInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ scenario }) => {
      try {
        const comparison = await withSalesDb((db) =>
          runCompareDesigns(db, caller.orgId, scenario),
        );

        const text = [
          `Design comparison (${comparison.scenario}):`,
          comparison.anomalyExplanation,
          `Flat spreadsheet rows: ${comparison.flatSpreadsheetRows.length} | 3NF rows: ${comparison.normalized3nfRows.length}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: comparison as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return recoverableError(
          `Database error while comparing designs for "${scenario}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List all members and roles in the signed-in user's company (admin or owner role required).",
      inputSchema: ListCompanyMembersInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (caller.role !== "admin" && caller.role !== "owner") {
        return recoverableError(
          "Forbidden (403): only company admins can list company members.",
        );
      }

      const rows = await env.DB.prepare(
        `SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role
         FROM member m
         JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ?
         ORDER BY m.createdAt ASC`,
      )
        .bind(caller.orgId)
        .all<{ userId: string; name: string; email: string; role: string }>();

      const members = rows.results ?? [];
      const lines = members
        .map((m) => `- ${m.name} (${m.email}) — ${m.role}`)
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text:
              members.length === 0
                ? "No members found in this company."
                : `Company [${caller.orgId}] members (${members.length}):\n${lines}`,
          },
        ],
        structuredContent: {
          orgId: caller.orgId,
          members,
        },
      };
    },
  );

  return server;
}

const mcpHandler = createMcpHandler(() => createServer(getCallerContext()), {
  route: "/mcp",
});

function jsonRpcErrorResponse(status: number, message: string): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    }),
    {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    },
  );
}

export default {
  async fetch(
    request: Request,
    envArg: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const auth = createAuth(envArg);

    if (
      url.pathname.startsWith("/.well-known/") ||
      url.pathname.startsWith("/api/auth/")
    ) {
      return auth.handler(request);
    }

    if (url.pathname === "/login") {
      return new Response(renderLoginPage(), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname === "/consent") {
      return new Response(renderConsentPage(url.searchParams), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname === "/mcp") {
      const resource = `${envArg.BETTER_AUTH_URL.replace(/\/+$/, "")}/mcp`;
      const protectedHandler = requireMcpAuth(
        auth,
        async (req, claims) => {
          const userId = typeof claims.sub === "string" ? claims.sub : "";
          const orgId = typeof claims.org_id === "string" ? claims.org_id : "";
          if (!userId || !orgId) {
            return jsonRpcErrorResponse(
              403,
              "Forbidden: token is missing user or organization identity.",
            );
          }

          // Look up current membership role in D1 on every request.
          const membership = await envArg.DB.prepare(
            `SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`,
          )
            .bind(orgId, userId)
            .first<{ role: string }>();

          if (!membership) {
            return jsonRpcErrorResponse(
              403,
              "Forbidden: caller is not a member of the token's organization.",
            );
          }

          return callerStore.run(
            { userId, orgId, role: membership.role },
            () => mcpHandler(req, envArg, ctx),
          );
        },
        { resource },
      );

      return protectedHandler(request);
    }

    return new Response(
      "Stockroom MCP server (Step 05 - Neon Postgres + 3NF Sales Schema). Connect at /mcp.",
      {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      },
    );
  },
} satisfies ExportedHandler<Env>;
