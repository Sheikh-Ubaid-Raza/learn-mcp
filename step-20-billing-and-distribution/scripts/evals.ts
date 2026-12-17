import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

/**
 * Step 20 evals.
 *
 * `npm run evals` runs two small checks against the deployed staging server:
 * 1. Choice-only: read tools/list from staging with EVAL_MCP_TOKEN, describe
 *    those tools to the Claude API, and check which tool and arguments the
 *    model chooses for each of the 20 prompts (nothing is executed).
 * 2. MCP connector: attach staging as a read-only MCP server through the
 *    Claude API's MCP connector for the prompts marked `connector: true`.
 *    Only read-only tools are enabled, and widget rendering is checked in the
 *    manual pass in claude.ai / Claude Desktop and ChatGPT.
 *
 * `npm run evals -- --validate` validates evals/prompts.json without making a
 * network call or spending API credits.
 *
 * Environment (read from process.env, then ignored .dev.vars / .env.neon):
 * - ANTHROPIC_API_KEY (required for a run)
 * - EVAL_MCP_TOKEN (required: OAuth access token for staging /mcp)
 * - EVAL_MCP_URL (optional, defaults to the Step 20 staging /mcp URL)
 * - EVAL_MODEL (optional, defaults to a small Claude model)
 * - EVAL_MIN_PASS_RATE (optional, 0 to 1; defaults to 1 so any drop blocks CI)
 */

const DEFAULT_MCP_URL =
  "https://learn-mcp-step-20-staging.ubaid-stockroom.workers.dev/mcp";
const DEFAULT_MODEL = "claude-haiku-4-5-20251001";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MCP_SERVER_NAME = "stockroom";
const MCP_CONNECTOR_BETA = "mcp-client-2025-11-20";
const PROTOCOL_VERSION = "2026-07-28";

/** The model-visible tools. get_order_form_options is app-only. */
export const MODEL_TOOLS = [
  "describe_schema",
  "answer_business_question",
  "compare_designs",
  "list_orders",
  "get_sales_summary",
  "compose_dashboard",
  "get_dashboard_kpis",
  "create_order",
  "add_to_draft",
  "view_draft",
  "clear_draft",
  "submit_draft",
  "open_order_form",
  "search_sales_policy",
  "find_products",
  "add_policy_document",
  "list_my_companies",
  "get_company_settings",
  "update_company_settings",
  "update_company_playbook",
  "list_company_members",
  "invite_member",
  "remove_member",
  "bulk_import_orders",
  "get_import_status",
  "start_sales_report",
  "generate_sales_report",
  "cancel_sales_report",
  "get_report_status",
  "approve_report",
  "list_recent_events",
  "get_my_plan",
  "upgrade_plan",
] as const;

const READ_ONLY_TOOLS = new Set<string>([
  "describe_schema",
  "answer_business_question",
  "compare_designs",
  "list_orders",
  "get_sales_summary",
  "compose_dashboard",
  "get_dashboard_kpis",
  "view_draft",
  "open_order_form",
  "search_sales_policy",
  "find_products",
  "list_my_companies",
  "get_company_settings",
  "list_company_members",
  "get_my_plan",
  "get_report_status",
  "list_recent_events",
]);

const WIDGET_URIS = [
  "ui://stockroom/my-plan.html",
  "ui://stockroom/dashboard.html",
  "ui://stockroom/orders-table.html",
  "ui://stockroom/sales-chart.html",
  "ui://stockroom/order-form.html",
  "ui://stockroom/task-status.html",
];

const ExpectedSchema = z.strictObject({
  tool: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).default({}),
  requiredArgumentKeys: z.array(z.string().min(1)).default([]),
  argumentIncludes: z.record(z.string(), z.string().min(1)).default({}),
  widget: z.string().nullable(),
});

const EvalCaseSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "case id must be kebab-case"),
  team: z.enum(["manager", "staff"]),
  prompt: z.string().min(10),
  expected: ExpectedSchema,
  connector: z.boolean().default(false),
});

const PromptFileSchema = z.strictObject({
  version: z.literal(1),
  description: z.string().min(1),
  cases: z.array(EvalCaseSchema),
});

export type EvalCase = z.infer<typeof EvalCaseSchema>;
export type PromptFile = z.infer<typeof PromptFileSchema>;

export interface MatchResult {
  ok: boolean;
  reasons: string[];
}

export function validatePromptFile(value: unknown): PromptFile {
  const file = PromptFileSchema.parse(value);
  if (file.cases.length !== 20) {
    throw new Error(`Expected 20 eval cases, found ${file.cases.length}.`);
  }
  const ids = new Set<string>();
  const seenTools = new Set<string>();
  let connectorCount = 0;
  for (const item of file.cases) {
    if (ids.has(item.id)) throw new Error(`Duplicate eval case id: ${item.id}`);
    ids.add(item.id);
    seenTools.add(item.expected.tool);
    if (!MODEL_TOOLS.includes(item.expected.tool as (typeof MODEL_TOOLS)[number])) {
      throw new Error(
        `Case ${item.id} expects unknown or app-only tool ${item.expected.tool}.`,
      );
    }
    if (item.expected.widget !== null && !WIDGET_URIS.includes(item.expected.widget)) {
      throw new Error(`Case ${item.id} has unknown widget ${item.expected.widget}.`);
    }
    if (item.connector) {
      connectorCount++;
      if (!READ_ONLY_TOOLS.has(item.expected.tool)) {
        throw new Error(
          `Case ${item.id} is marked connector but expects write tool ${item.expected.tool}.`,
        );
      }
    }
    for (const key of Object.values(item.expected.argumentIncludes)) {
      if (!key.trim()) throw new Error(`Case ${item.id} has an empty argumentIncludes value.`);
    }
  }
  for (const required of ["compose_dashboard", "get_dashboard_kpis"]) {
    if (!seenTools.has(required)) {
      throw new Error(`Prompt set does not cover Step 20 tool ${required}.`);
    }
  }
  if (connectorCount === 0) {
    throw new Error("Prompt set needs at least one connector case.");
  }
  return file;
}

/** Checks that every expected object field is present and equal, recursively. */
export function deepSubsetMatch(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") {
    return Object.is(actual, expected);
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((value, index) => deepSubsetMatch(actual[index], value))
    );
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
    return false;
  }
  const record = actual as Record<string, unknown>;
  return Object.entries(expected as Record<string, unknown>).every(
    ([key, value]) => key in record && deepSubsetMatch(record[key], value),
  );
}

export function matchExpected(
  actual: { name: string | null; arguments: Record<string, unknown> },
  expected: EvalCase["expected"],
): MatchResult {
  const reasons: string[] = [];
  if (actual.name !== expected.tool) {
    reasons.push(`expected ${expected.tool}, got ${actual.name ?? "no tool call"}`);
  }
  if (!deepSubsetMatch(actual.arguments, expected.arguments)) {
    reasons.push(
      `arguments did not match ${JSON.stringify(expected.arguments)} (got ${JSON.stringify(actual.arguments)})`,
    );
  }
  for (const key of expected.requiredArgumentKeys) {
    const value = actual.arguments[key];
    if (
      value === undefined ||
      value === null ||
      (typeof value === "string" && value.trim() === "")
    ) {
      reasons.push(`missing required argument ${key}`);
    }
  }
  for (const [key, needle] of Object.entries(expected.argumentIncludes)) {
    const value = actual.arguments[key];
    if (typeof value !== "string" || !value.toLowerCase().includes(needle.toLowerCase())) {
      reasons.push(`argument ${key} should include ${JSON.stringify(needle)}`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

const McpToolSchema = z.looseObject({
  name: z.string().min(1),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
});

const ToolsListResponseSchema = z.looseObject({
  result: z.looseObject({
    tools: z.array(McpToolSchema),
  }),
});

export type McpTool = z.infer<typeof McpToolSchema>;

export function modelVisibleTools(tools: McpTool[]): McpTool[] {
  return tools.filter((tool) => {
    const ui = tool._meta?.ui;
    if (!ui || typeof ui !== "object" || Array.isArray(ui)) return true;
    const visibility = (ui as Record<string, unknown>).visibility;
    if (!Array.isArray(visibility)) return true;
    return visibility.includes("model");
  });
}

export function toAnthropicTool(tool: McpTool): {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
} {
  return {
    name: tool.name,
    description: tool.description ?? "",
    input_schema: tool.inputSchema ?? { type: "object", properties: {} },
  };
}

const ContentBlockSchema = z.looseObject({
  type: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
  server_name: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  tool_use_id: z.string().optional(),
  is_error: z.boolean().optional(),
  text: z.string().optional(),
});

const MessageResponseSchema = z.looseObject({
  content: z.array(ContentBlockSchema),
  stop_reason: z.string().nullable().optional(),
});

export type MessageResponse = z.infer<typeof MessageResponseSchema>;

/** Reads a JSON-RPC tools/list response from staging. Never logs the token. */
export async function fetchStagingTools(
  url: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<McpTool[]> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": {
            name: "stockroom-step-20-evals",
            version: "1",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  if (!response.ok) {
    throw new Error(
      `Staging tools/list returned HTTP ${response.status}. Add a valid EVAL_MCP_TOKEN for the deployed server.`,
    );
  }
  const parsed = ToolsListResponseSchema.parse(await response.json());
  return modelVisibleTools(parsed.result.tools);
}

export function extractChoiceResult(
  response: MessageResponse,
): { name: string | null; arguments: Record<string, unknown>; note: string } {
  const toolUse = response.content.find((block) => block.type === "tool_use");
  if (!toolUse) {
    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join(" ")
      .trim();
    return {
      name: null,
      arguments: {},
      note: `model answered with text instead of a tool call${text ? `: ${text.slice(0, 160)}` : ""}`,
    };
  }
  return {
    name: toolUse.name ?? null,
    arguments: toolUse.input ?? {},
    note: `stop_reason=${response.stop_reason ?? "unknown"}`,
  };
}

export function extractConnectorResult(response: MessageResponse): {
  name: string | null;
  arguments: Record<string, unknown>;
  note: string;
  executed: boolean;
} {
  const toolUse = response.content.find((block) => block.type === "mcp_tool_use");
  if (!toolUse) {
    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join(" ")
      .trim();
    return {
      name: null,
      arguments: {},
      executed: false,
      note: `model did not call an MCP tool${text ? `: ${text.slice(0, 160)}` : ""}`,
    };
  }
  const results = response.content.filter(
    (block) =>
      block.type === "mcp_tool_result" &&
      (toolUse.id === undefined || block.tool_use_id === undefined || block.tool_use_id === toolUse.id),
  );
  const errorResult = results.find((block) => block.is_error === true);
  const sameServer = toolUse.server_name === undefined || toolUse.server_name === MCP_SERVER_NAME;
  const noteParts = [`stop_reason=${response.stop_reason ?? "unknown"}`];
  if (!sameServer) noteParts.push(`server=${toolUse.server_name ?? "unknown"}`);
  if (results.length === 0) noteParts.push("no mcp_tool_result returned");
  if (errorResult) noteParts.push("tool returned is_error=true");
  return {
    name: toolUse.name ?? null,
    arguments: toolUse.input ?? {},
    executed: results.length > 0 && !errorResult,
    note: noteParts.join("; "),
  };
}

const AnthropicErrorSchema = z.looseObject({
  error: z
    .looseObject({
      type: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

class EvalApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "EvalApiError";
  }
}

async function callAnthropic(
  body: Record<string, unknown>,
  apiKey: string,
  beta: string | undefined,
  fetchImpl: typeof fetch,
): Promise<MessageResponse> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
  };
  if (beta) headers["anthropic-beta"] = beta;
  const response = await fetchImpl(ANTHROPIC_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const error = AnthropicErrorSchema.safeParse(parsed);
    const type = error.success ? error.data.error?.type : undefined;
    const message = error.success ? error.data.error?.message : undefined;
    throw new EvalApiError(
      response.status,
      `Claude API returned HTTP ${response.status}${type ? ` (${type})` : ""}${message ? `: ${message.slice(0, 200)}` : ""}`,
    );
  }
  return MessageResponseSchema.parse(parsed);
}

interface ResultRow {
  id: string;
  mode: "choice" | "connector";
  expectedTool: string;
  expectedArguments: string;
  chosenTool: string;
  argsOk: boolean;
  passed: boolean;
  note: string;
}

function markdownTable(rows: ResultRow[]): string {
  const escape = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");
  const lines = [
    "| # | Case | Mode | Expected tool | Expected arguments | Chosen tool | Args | Result | Note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  rows.forEach((row, index) => {
    lines.push(
      `| ${index + 1} | ${escape(row.id)} | ${row.mode} | ${escape(row.expectedTool)} | ${escape(row.expectedArguments)} | ${escape(row.chosenTool)} | ${row.argsOk ? "match" : "mismatch"} | ${row.passed ? "PASS" : "FAIL"} | ${escape(row.note)} |`,
    );
  });
  return lines.join("\n");
}

interface DevVars {
  [key: string]: string;
}

async function readDevVarFiles(): Promise<DevVars> {
  const values: DevVars = {};
  for (const file of [".env.neon", ".dev.vars"]) {
    let text: string;
    try {
      text = await readFile(resolve(process.cwd(), file), "utf8");
    } catch {
      continue;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const value = line
        .slice(eq + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "");
      if (key && value) values[key] = value;
    }
  }
  return values;
}

function arg(name: string, argv: string[]): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const promptsPath = resolve(process.cwd(), "evals", "prompts.json");
  const rawPrompts: unknown = JSON.parse(await readFile(promptsPath, "utf8"));
  const promptFile = validatePromptFile(rawPrompts);
  const connectorCases = promptFile.cases.filter((item) => item.connector);

  if (argv.includes("--validate")) {
    console.log(
      `Validated ${promptFile.cases.length} eval cases (${MODEL_TOOLS.length} model-visible tools, ${connectorCases.length} read-only connector cases). No network or API calls were made.`,
    );
    return;
  }

  const devVars = await readDevVarFiles();
  const envValue = (key: string) => process.env[key]?.trim() || devVars[key]?.trim();
  const apiKey = envValue("ANTHROPIC_API_KEY");
  const mcpToken = envValue("EVAL_MCP_TOKEN");
  const mcpUrl = envValue("EVAL_MCP_URL") || DEFAULT_MCP_URL;
  const model = arg("--model", argv) ?? envValue("EVAL_MODEL") ?? DEFAULT_MODEL;
  const minPassRateRaw = envValue("EVAL_MIN_PASS_RATE");
  const minPassRate = minPassRateRaw === undefined ? 1 : Number(minPassRateRaw);
  if (!Number.isFinite(minPassRate) || minPassRate <= 0 || minPassRate > 1) {
    throw new Error("EVAL_MIN_PASS_RATE must be a number greater than 0 and at most 1 (for example 1 or 0.9).");
  }

  if (!mcpToken) {
    throw new Error(
      "EVAL_MCP_TOKEN is missing. Connect the deployed server in a client (or use MCP Inspector) to obtain an OAuth access token, add EVAL_MCP_TOKEN to the git-ignored .dev.vars, then rerun `npm run evals`. Nothing was called and no credits were spent.",
    );
  }
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is missing. Add it to the git-ignored .dev.vars (or process.env), then rerun `npm run evals`. Nothing was called.",
    );
  }

  console.log(`Reading tools/list from ${mcpUrl} ...`);
  const tools = await fetchStagingTools(mcpUrl, mcpToken);
  const toolDefinitions = tools.map(toAnthropicTool);
  const stagingNames = new Set(tools.map((tool) => tool.name));
  const missingTools = MODEL_TOOLS.filter((name) => !stagingNames.has(name));
  console.log(
    `Staging exposes ${tools.length} model-visible tools${missingTools.length ? ` (missing: ${missingTools.join(", ")})` : ""}.`,
  );

  const rows: ResultRow[] = [];
  const skipAuto = argv.includes("--skip-choice");
  const skipConnector = argv.includes("--skip-connector");

  if (!skipAuto) {
    for (const item of promptFile.cases) {
      const expectedArgs = JSON.stringify(item.expected.arguments);
      try {
        const response = await callAnthropic(
          {
            model,
            max_tokens: 1024,
            temperature: 0,
            system:
              "You are choosing a tool for Stockroom's sales assistant. Call the single best tool for the user's request with the correct arguments. Do not answer the user in text and do not ask the user to choose a tool.",
            tools: toolDefinitions,
            tool_choice: { type: "auto" },
            messages: [{ role: "user", content: item.prompt }],
          },
          apiKey,
          undefined,
          fetch,
        );
        const choice = extractChoiceResult(response);
        const match = matchExpected(choice, item.expected);
        rows.push({
          id: item.id,
          mode: "choice",
          expectedTool: item.expected.tool,
          expectedArguments: expectedArgs,
          chosenTool: choice.name ?? "none",
          argsOk: match.reasons.every((reason) => !reason.startsWith("arguments") && !reason.startsWith("missing required") && !reason.startsWith("argument ")),
          passed: match.ok,
          note: match.ok ? choice.note : `${match.reasons.join("; ")} (${choice.note})`,
        });
        console.log(`${match.ok ? "PASS" : "FAIL"} choice ${item.id}: ${choice.name ?? "no tool"}`);
      } catch (error) {
        if (error instanceof EvalApiError && [401, 403].includes(error.status)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        rows.push({
          id: item.id,
          mode: "choice",
          expectedTool: item.expected.tool,
          expectedArguments: expectedArgs,
          chosenTool: "error",
          argsOk: false,
          passed: false,
          note: message.slice(0, 240),
        });
        console.log(`FAIL choice ${item.id}: ${message.slice(0, 160)}`);
      }
    }
  }

  if (!skipConnector) {
    const enabled = [...READ_ONLY_TOOLS].filter((name) => stagingNames.has(name));
    for (const item of connectorCases) {
      const expectedArgs = JSON.stringify(item.expected.arguments);
      try {
        const response = await callAnthropic(
          {
            model,
            max_tokens: 1024,
            temperature: 0,
            system:
              "You are Stockroom's sales assistant. Use the connected Stockroom MCP server's read-only tools to carry out the user's request. Do not attempt writes.",
            mcp_servers: [
              {
                type: "url",
                url: mcpUrl,
                name: MCP_SERVER_NAME,
                authorization_token: mcpToken,
              },
            ],
            tools: [
              {
                type: "mcp_toolset",
                mcp_server_name: MCP_SERVER_NAME,
                default_config: { enabled: false },
                configs: Object.fromEntries(enabled.map((name) => [name, { enabled: true }])),
              },
            ],
            messages: [{ role: "user", content: item.prompt }],
          },
          apiKey,
          MCP_CONNECTOR_BETA,
          fetch,
        );
        const connector = extractConnectorResult(response);
        const match = matchExpected(connector, item.expected);
        const passed = match.ok && connector.executed;
        const notes = [...match.reasons];
        if (!connector.executed) notes.push("tool result missing or was an error");
        notes.push(connector.note);
        rows.push({
          id: item.id,
          mode: "connector",
          expectedTool: item.expected.tool,
          expectedArguments: expectedArgs,
          chosenTool: connector.name ?? "none",
          argsOk: match.reasons.every((reason) => !reason.startsWith("arguments") && !reason.startsWith("missing required") && !reason.startsWith("argument ")),
          passed,
          note: notes.join("; "),
        });
        console.log(`${passed ? "PASS" : "FAIL"} connector ${item.id}: ${connector.name ?? "no tool"}`);
      } catch (error) {
        if (error instanceof EvalApiError && [401, 403].includes(error.status)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        rows.push({
          id: item.id,
          mode: "connector",
          expectedTool: item.expected.tool,
          expectedArguments: expectedArgs,
          chosenTool: "error",
          argsOk: false,
          passed: false,
          note: message.slice(0, 240),
        });
        console.log(`FAIL connector ${item.id}: ${message.slice(0, 160)}`);
      }
    }
  }

  const choiceRows = rows.filter((row) => row.mode === "choice");
  const connectorRows = rows.filter((row) => row.mode === "connector");
  const passedChoice = choiceRows.filter((row) => row.passed).length;
  const passedConnector = connectorRows.filter((row) => row.passed).length;
  const totalRows = rows.length;
  const passedTotal = passedChoice + passedConnector;
  const passRate = totalRows > 0 ? passedTotal / totalRows : 0;
  const generatedAt = new Date().toISOString();
  const out = [
    "# Automated eval results",
    "",
    `- Generated (UTC): ${generatedAt}`,
    `- Model: \`${model}\``,
    `- Staging tools/list: \`${mcpUrl}\` (${tools.length} model-visible tools)`,
    `- Choice-only: ${passedChoice}/${choiceRows.length} passed`,
    `- Read-only MCP connector: ${passedConnector}/${connectorRows.length} passed`,
    `- Overall pass rate: ${passedTotal}/${totalRows} (${(passRate * 100).toFixed(1)}%; required ${(minPassRate * 100).toFixed(1)}%)`,
    "- Widgets are not rendered through the API; check them in the manual pass (`evals/results-manual.md`).",
    "",
    markdownTable(rows),
    "",
  ].join("\n");
  await writeFile(resolve(process.cwd(), "evals", "results-auto.md"), out, "utf8");
  console.log(`Wrote evals/results-auto.md (${passedChoice}/${choiceRows.length} choice, ${passedConnector}/${connectorRows.length} connector).`);
  if (passRate < minPassRate) {
    console.error(`Eval pass rate ${(passRate * 100).toFixed(1)}% is below the required ${(minPassRate * 100).toFixed(1)}%; blocking release.`);
    process.exitCode = 1;
  }
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
