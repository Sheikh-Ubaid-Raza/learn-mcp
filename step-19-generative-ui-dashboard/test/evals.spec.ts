import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractChoiceResult,
  extractConnectorResult,
  fetchStagingTools,
  matchExpected,
  modelVisibleTools,
  toAnthropicTool,
  validatePromptFile,
  type MessageResponse,
} from "../scripts/evals";

describe("eval prompt set", () => {
  const raw: unknown = JSON.parse(
    readFileSync(resolve(process.cwd(), "evals/prompts.json"), "utf8"),
  );

  it("has 20 unique realistic cases covering the dashboard tools and key flows", () => {
    const file = validatePromptFile(raw);
    expect(file.cases).toHaveLength(20);
    expect(new Set(file.cases.map((item) => item.id)).size).toBe(20);
    expect(file.cases.filter((item) => item.connector)).toHaveLength(15);
    expect(file.cases.some((item) => item.expected.tool === "compose_dashboard")).toBe(true);
    expect(file.cases.some((item) => item.expected.tool === "get_dashboard_kpis")).toBe(true);
    expect(
      file.cases.filter((item) => item.expected.widget === "ui://stockroom/dashboard.html"),
    ).toHaveLength(5);
  });

  it("rejects a set with the wrong size, missing dashboard tools or a connector write tool", () => {
    const file = validatePromptFile(raw);
    expect(() =>
      validatePromptFile({ ...file, cases: file.cases.slice(0, 19) }),
    ).toThrow("Expected 20");

    const missingDashboard = structuredClone(file);
    for (const item of missingDashboard.cases) {
      if (item.expected.tool === "get_dashboard_kpis") {
        item.expected.tool = "get_sales_summary";
      }
    }
    expect(() => validatePromptFile(missingDashboard)).toThrow(
      "does not cover Step 19 tool get_dashboard_kpis",
    );

    const bad = structuredClone(file);
    const writeCase = bad.cases.find((item) => item.expected.tool === "add_to_draft");
    expect(writeCase).toBeDefined();
    if (writeCase) {
      writeCase.connector = true;
      expect(() => validatePromptFile(bad)).toThrow("connector but expects write tool");
    }
  });
});

describe("eval result matching", () => {
  const expected = {
    tool: "create_order",
    arguments: {
      customerId: "cust_01",
      items: [{ productId: "prod_boxes", quantity: 2 }],
    },
    requiredArgumentKeys: ["orderDate"],
    argumentIncludes: {},
    widget: null,
  };

  it("matches nested expected arguments as a subset", () => {
    const result = matchExpected(
      {
        name: "create_order",
        arguments: {
          customerId: "cust_01",
          orderDate: "2026-12-10",
          status: "pending",
          items: [{ productId: "prod_boxes", quantity: 2 }],
        },
      },
      expected,
    );
    expect(result).toEqual({ ok: true, reasons: [] });
  });

  it("explains a wrong tool, wrong nested argument and missing key", () => {
    const result = matchExpected(
      {
        name: "answer_business_question",
        arguments: {
          customerId: "cust_01",
          items: [{ productId: "prod_boxes", quantity: 3 }],
        },
      },
      expected,
    );
    expect(result.ok).toBe(false);
    expect(result.reasons.join(" | ")).toContain("expected create_order");
    expect(result.reasons.join(" | ")).toContain("arguments did not match");
    expect(result.reasons.join(" | ")).toContain("missing required argument orderDate");
  });

  it("checks required keys and case-insensitive argument substrings", () => {
    const result = matchExpected(
      {
        name: "update_company_playbook",
        arguments: { signoffSteps: "1. manager approves discounts over 10%" },
      },
      {
        tool: "update_company_playbook",
        arguments: {},
        requiredArgumentKeys: ["signoffSteps"],
        argumentIncludes: { signoffSteps: "Manager approves discounts" },
        widget: null,
      },
    );
    expect(result.ok).toBe(true);
  });
});

describe("staging tools and response extraction", () => {
  const toolsPayload = {
    jsonrpc: "2.0",
    id: 1,
    result: {
      tools: [
        {
          name: "list_orders",
          description: "List orders.",
          inputSchema: { type: "object", properties: { status: { type: "string" } } },
        },
        {
          name: "get_order_form_options",
          description: "App-only helper.",
          inputSchema: { type: "object", properties: {} },
          _meta: { ui: { visibility: ["app"] } },
        },
        {
          name: "open_order_form",
          description: "Open form.",
          inputSchema: { type: "object", properties: {} },
          _meta: { ui: { visibility: ["model", "app"] } },
        },
      ],
    },
  };

  it("filters app-only tools and maps MCP inputSchema to Anthropic tool format", () => {
    const visible = modelVisibleTools(toolsPayload.result.tools);
    expect(visible.map((tool) => tool.name)).toEqual(["list_orders", "open_order_form"]);
    expect(toAnthropicTool(visible[0])).toEqual({
      name: "list_orders",
      description: "List orders.",
      input_schema: { type: "object", properties: { status: { type: "string" } } },
    });
  });

  it("reads tools/list from staging with the bearer token and protocol _meta", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify(toolsPayload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const tools = await fetchStagingTools("https://example.test/mcp", "test-token", fakeFetch);
    expect(tools.map((tool) => tool.name)).toEqual(["list_orders", "open_order_form"]);
    expect(seenUrl).toBe("https://example.test/mcp");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-token");
    const body = JSON.parse(String(seenInit?.body)) as {
      method: string;
      params: { _meta: Record<string, unknown> };
    };
    expect(body.method).toBe("tools/list");
    expect(body.params._meta["io.modelcontextprotocol/protocolVersion"]).toBe("2026-07-28");
  });

  it("fails clearly on a non-200 tools/list without echoing the token", async () => {
    const fakeFetch = (async () =>
      new Response("unauthorized", { status: 401 })) as typeof fetch;
    await expect(
      fetchStagingTools("https://example.test/mcp", "secret-token-value", fakeFetch),
    ).rejects.toThrow("HTTP 401");
    try {
      await fetchStagingTools("https://example.test/mcp", "secret-token-value", fakeFetch);
    } catch (error) {
      expect(String(error)).not.toContain("secret-token-value");
    }
  });

  it("extracts choice-only tool_use and MCP connector tool_use plus result blocks", () => {
    const choiceResponse: MessageResponse = {
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "list_orders",
          input: { status: "pending" },
        },
      ],
    };
    expect(extractChoiceResult(choiceResponse)).toEqual({
      name: "list_orders",
      arguments: { status: "pending" },
      note: "stop_reason=tool_use",
    });

    const noTool: MessageResponse = {
      stop_reason: "end_turn",
      content: [{ type: "text", text: "I can help with that." }],
    };
    expect(extractChoiceResult(noTool).name).toBeNull();

    const connectorResponse: MessageResponse = {
      stop_reason: "end_turn",
      content: [
        {
          type: "mcp_tool_use",
          id: "mcptoolu_1",
          server_name: "stockroom",
          name: "get_company_settings",
          input: {},
        },
        {
          type: "mcp_tool_result",
          tool_use_id: "mcptoolu_1",
          is_error: false,
          content: [{ type: "text", text: "Company settings..." }],
        },
      ],
    };
    const connector = extractConnectorResult(connectorResponse);
    expect(connector.name).toBe("get_company_settings");
    expect(connector.executed).toBe(true);

    const errorResponse: MessageResponse = {
      stop_reason: "end_turn",
      content: [
        {
          type: "mcp_tool_use",
          id: "mcptoolu_2",
          server_name: "stockroom",
          name: "search_sales_policy",
          input: { question: "returns" },
        },
        {
          type: "mcp_tool_result",
          tool_use_id: "mcptoolu_2",
          is_error: true,
          content: [{ type: "text", text: "boom" }],
        },
      ],
    };
    const failed = extractConnectorResult(errorResponse);
    expect(failed.executed).toBe(false);
    expect(failed.note).toContain("is_error=true");
  });
});
