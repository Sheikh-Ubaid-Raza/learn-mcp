import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const GreetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1, "name must not be empty")
    .max(100, "name must be 100 characters or fewer")
    .describe("The person's name to greet."),
});

const GreetOutput = z.object({
  greeting: z.string(),
  name: z.string(),
});

const GetTimeInput = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Optional IANA timezone name (for example 'Asia/Karachi' or 'America/New_York'). Defaults to 'UTC'.",
    ),
});

const GetTimeOutput = z.object({
  timezone: z.string(),
  formatted: z.string(),
  iso: z.string(),
});

/**
 * Builds a fresh McpServer per request so no request state is ever shared
 * across concurrent invocations in the same Worker isolate.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly greeting for a person by name. Use this when the user asks to greet someone or test the connection.",
      inputSchema: GreetInput,
      outputSchema: GreetOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const output = {
        greeting: `Hello, ${name}! Welcome to Stockroom's MCP server.`,
        name,
      };
      return {
        content: [{ type: "text", text: output.greeting }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time, optionally formatted for an IANA timezone such as 'Asia/Karachi' or 'UTC'. Use this when the user asks what time it is.",
      inputSchema: GetTimeInput,
      outputSchema: GetTimeOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();
      let formatted: string;

      try {
        formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${tz}". Try a standard identifier like "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
        };
      }

      const output = {
        timezone: tz,
        formatted,
        iso: now.toISOString(),
      };
      return {
        content: [
          {
            type: "text",
            text: `Current time in ${tz}: ${formatted} (${output.iso})`,
          },
        ],
        structuredContent: output,
      };
    },
  );

  return server;
}

// Created once at module level; invokes createServer() per request.
const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    return new Response("Stockroom MCP server (Step 01). Connect at /mcp.", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;
