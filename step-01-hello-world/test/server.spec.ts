import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: {
    tools?: Array<{ name: string; description?: string }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function callMcp(
  id: number,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const response = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });

  expect(response.status).toBe(200);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`Expected SSE data line, got: ${raw}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }

  return (await response.json()) as JsonRpcResponse;
}

describe("learn-mcp-step-01", () => {
  it("lists greet and get_time tools", async () => {
    const res = await callMcp(1, "tools/list");
    const names = res.result?.tools?.map((t) => t.name) ?? [];
    expect(names).toEqual(["greet", "get_time"]);
  });

  it("handles 20 concurrent greet calls without mixing names", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Rep-${i + 1}`);
    const responses = await Promise.all(
      names.map((name, idx) =>
        callMcp(idx + 10, "tools/call", {
          name: "greet",
          arguments: { name },
        }),
      ),
    );

    responses.forEach((res, idx) => {
      const expectedName = names[idx];
      expect(res.error).toBeUndefined();
      expect(res.result?.isError).not.toBe(true);
      expect(res.result?.structuredContent).toEqual({
        name: expectedName,
        greeting: `Hello, ${expectedName}! Welcome to Stockroom's MCP server.`,
      });
      expect(res.result?.content?.[0]?.text).toContain(expectedName);
    });
  });

  it("returns formatted time for a valid IANA timezone", async () => {
    const res = await callMcp(100, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });

    expect(res.error).toBeUndefined();
    expect(res.result?.isError).not.toBe(true);
    expect(res.result?.structuredContent?.timezone).toBe("Asia/Karachi");
    expect(typeof res.result?.structuredContent?.iso).toBe("string");
  });

  it("returns a recoverable error for an invalid timezone", async () => {
    const res = await callMcp(101, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus_Mons" },
    });

    expect(res.error).toBeUndefined();
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content?.[0]?.text).toContain("Invalid IANA timezone");
  });
});
