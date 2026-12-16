import { afterEach, describe, expect, it, vi } from "vitest";
import { runInTenantTransaction, type QueryExecutor } from "../src/db";
import { EventMessage } from "../src/events";
import {
  buildOrderImportBatches,
  OrderImportMessageSchema,
} from "../src/order-imports";
import {
  TraceContextSchema,
  activeTraceContext,
  activeTraceId,
  configureTracing,
  withLinkedSpan,
  withQueueConsumeSpan,
  withQueuePublishSpan,
  withSpan,
  type TraceContext,
  type TraceSpan,
  type TracingAdapter,
} from "../src/observability";
import { audit, markToolOutput, rpcErrorType } from "../src/security";
import { routeTenantDb } from "../src/tenant-router";
import type { TenantContext } from "../src/tenant";

interface RecordedSpan {
  name: string;
  parent?: string;
  attributes: Record<string, string | number | boolean | undefined>;
  links: Array<{ context: TraceContext; attributes?: Record<string, unknown> }>;
  exception?: { name: string; message: string };
  status?: { code: string; message?: string };
}

function fakeTracing() {
  const spans: RecordedSpan[] = [];
  const stack: Array<{ name: string; index: number }> = [];
  const adapter: TracingAdapter = {
    getActiveSpan: () =>
      stack.length ? handles[stack[stack.length - 1].index] : undefined,
    enterSpan: (async <T>(
      name: string,
      callback: (span: TraceSpan) => T,
    ): Promise<T> => {
      const record: RecordedSpan = {
        name,
        parent: stack.at(-1)?.name,
        attributes: {},
        links: [],
      };
      spans.push(record);
      const index = spans.length - 1;
      const span: TraceSpan = {
        spanContext: () => ({
          traceId: "1".repeat(32),
          spanId: (index + 1).toString(16).padStart(16, "0"),
          traceFlags: 1,
        }),
        setAttribute: (key, value) => {
          record.attributes[key] = value;
        },
        setAttributes: (attributes) => {
          Object.assign(record.attributes, attributes);
        },
        recordException: (exception) => {
          record.exception = exception;
        },
        setStatus: (status) => {
          record.status = status;
        },
        addLink: (link) => {
          record.links.push(link);
        },
      };
      handles[index] = span;
      stack.push({ name, index });
      try {
        return await callback(span);
      } finally {
        stack.pop();
      }
    }) as TracingAdapter["enterSpan"],
  };
  const handles: TraceSpan[] = [];
  return { adapter, spans };
}

afterEach(() => {
  configureTracing(undefined);
  vi.restoreAllMocks();
});

describe("tracing adapter and span helpers", () => {
  it("nests spans, records fixed attributes and returns the callback result", async () => {
    const { adapter, spans } = fakeTracing();
    configureTracing(adapter);

    const result = await withSpan(
      "test.outer",
      { "stockroom.test": "outer" },
      async () => {
        expect(activeTraceId()).toBe("1".repeat(32));
        return withSpan("test.inner", { "stockroom.test": "inner" }, async () => 42);
      },
    );

    expect(result).toBe(42);
    expect(spans.map((span) => span.name)).toEqual(["test.outer", "test.inner"]);
    expect(spans[1].parent).toBe("test.outer");
    expect(spans[0].attributes["stockroom.test"]).toBe("outer");
    expect(spans.every((span) => span.status?.code === "ok")).toBe(true);
    configureTracing(undefined);
    expect(activeTraceId()).toBeUndefined();
    expect(activeTraceContext()).toBeUndefined();
  });

  it("records a fixed exception label and never copies the exception message", async () => {
    const { adapter, spans } = fakeTracing();
    configureTracing(adapter);
    const canary = "synthetic-customer-phone-and-secret";

    await expect(
      withSpan("test.failure", {}, async () => {
        throw new Error(canary);
      }),
    ).rejects.toThrow(canary);

    expect(spans[0].exception).toEqual({
      name: "Error",
      message: "operation_failed",
    });
    expect(spans[0].status).toEqual({ code: "error", message: "operation_failed" });
    expect(JSON.stringify(spans)).not.toContain(canary);
  });

  it("passes through unchanged when tracing is not configured", async () => {
    configureTracing(undefined);
    await expect(
      withSpan("test.noop", {}, async () => "ok"),
    ).resolves.toBe("ok");
    await expect(
      withLinkedSpan("test.noop", {}, [undefined], async () => "ok"),
    ).resolves.toBe("ok");
  });

  it("only accepts valid trace contexts", () => {
    const valid = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      traceFlags: 1,
    };
    expect(TraceContextSchema.parse(valid)).toEqual(valid);
    for (const bad of [
      { ...valid, traceId: "short" },
      { ...valid, spanId: "short" },
      { ...valid, traceFlags: 256 },
      { ...valid, extra: true },
    ]) {
      expect(TraceContextSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("links a consumer span to the producer context carried in the message", async () => {
    const { adapter, spans } = fakeTracing();
    configureTracing(adapter);
    let created: TraceContext | undefined;

    await withQueuePublishSpan(
      "learn-mcp-step-19-events",
      { "stockroom.queue.kind": "events" },
      async (trace) => {
        created = trace;
      },
    );
    expect(created).toMatchObject({
      traceId: "1".repeat(32),
      spanId: "1".padStart(16, "0"),
      traceFlags: 1,
    });

    await withQueueConsumeSpan(
      "learn-mcp-step-19-events",
      "process",
      { "stockroom.queue.kind": "events" },
      created,
      async () => undefined,
    );

    const publish = spans.find((span) => span.name === "queue.publish");
    const consume = spans.find((span) => span.name === "queue.consume");
    expect(publish?.attributes).toMatchObject({
      "messaging.system": "cloudflare-queues",
      "messaging.destination.name": "learn-mcp-step-19-events",
      "messaging.operation": "publish",
      "stockroom.queue.kind": "events",
    });
    expect(consume?.links).toEqual([
      {
        context: created,
        attributes: { "messaging.link": "producer" },
      },
    ]);
  });
});

describe("database boundary spans", () => {
  it("wraps the tenant transaction and route in custom spans", async () => {
    const { adapter, spans } = fakeTracing();
    configureTracing(adapter);
    const queries: string[] = [];
    const db: QueryExecutor = {
      async query(sql) {
        queries.push(sql);
        return { rows: [], rowCount: 0 };
      },
    };

    const result = await routeTenantDb(
      {},
      { orgId: "org_span", databaseBinding: "HYPERDRIVE" },
      async () => "tenant-result",
      db,
    );

    expect(result).toBe("tenant-result");
    expect(queries[0]).toBe("BEGIN");
    expect(queries[1]).toContain("set_config('app.tenant_id', $1, true)");
    expect(queries[2]).toBe("COMMIT");
    expect(spans.map((span) => span.name)).toEqual([
      "db.tenant_route",
      "db.tenant_transaction",
    ]);
    expect(spans[0].attributes["stockroom.database.route"]).toBe("override");
    expect(spans[1].attributes["stockroom.rls.scope"]).toBe("transaction_local");
  });

  it("rolls back and marks the span failed when the transaction body throws", async () => {
    const { adapter, spans } = fakeTracing();
    configureTracing(adapter);
    const queries: string[] = [];
    const db: QueryExecutor = {
      async query(sql) {
        queries.push(sql);
        return { rows: [], rowCount: 0 };
      },
    };

    await expect(
      runInTenantTransaction(db, "org_span", async () => {
        throw new Error("synthetic failure");
      }),
    ).rejects.toThrow("synthetic failure");

    expect(queries).toEqual([
      "BEGIN",
      "SELECT set_config('app.tenant_id', $1, true)",
      "ROLLBACK",
    ]);
    expect(spans[0].status?.code).toBe("error");
  });
});

describe("queue and workflow trace propagation", () => {
  it("accepts messages with and without trace context for backward compatibility", () => {
    const envelope = {
      orgId: "org_a",
      userId: "user_a",
      requestId: "request_a",
    };
    const trace = {
      traceId: "c".repeat(32),
      spanId: "d".repeat(16),
      traceFlags: 1,
    };

    const oldEvent = EventMessage.parse({
      eventId: crypto.randomUUID(),
      envelope,
    });
    expect(oldEvent.trace).toBeUndefined();
    expect(
      EventMessage.parse({
        eventId: crypto.randomUUID(),
        envelope,
        trace,
      }).trace,
    ).toEqual(trace);
    expect(
      EventMessage.safeParse({
        eventId: crypto.randomUUID(),
        envelope,
        trace: { ...trace, traceId: "not-hex" },
      }).success,
    ).toBe(false);

    const row = { rowNo: 1, problem: "Row has 3 cells." };
    const messages = buildOrderImportBatches("imp_1", envelope, [row], trace);
    expect(messages).toHaveLength(1);
    expect(OrderImportMessageSchema.parse(messages[0]).trace).toEqual(trace);
    expect(
      OrderImportMessageSchema.parse({
        ...messages[0],
        trace: undefined,
      }).trace,
    ).toBeUndefined();
  });

  it("links workflow spans to the originating call", async () => {
    const { adapter, spans } = fakeTracing();
    configureTracing(adapter);
    const origin: TraceContext = {
      traceId: "e".repeat(32),
      spanId: "f".repeat(16),
      traceFlags: 1,
    };

    await withLinkedSpan(
      "workflow.execute",
      { "stockroom.workflow.kind": "sales-report" },
      [origin],
      async () => undefined,
    );

    expect(spans[0].links).toEqual([
      {
        context: origin,
        attributes: { "stockroom.link.kind": "origin" },
      },
    ]);
  });
});

describe("structured tool-call logging", () => {
  const tenant: TenantContext = {
    orgId: "org_log",
    userId: "user_log",
    role: "admin",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: "request_log",
  };

  it("writes fixed structured fields and correlates with the active trace", async () => {
    const { adapter } = fakeTracing();
    configureTracing(adapter);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await withSpan("test.tool", {}, async () => {
      audit(tenant, "list_orders", "completed", Date.now() - 10, "none");
    });

    expect(log).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(log.mock.calls[0][0])) as Record<
      string,
      unknown
    >;
    expect(line).toMatchObject({
      event: "mcp.audit",
      company: "org:org_log",
      user: "user_log",
      requestId: "request_log",
      tool: "list_orders",
      result: "completed",
      errorType: "none",
      traceId: "1".repeat(32),
    });
    expect(typeof line.durationMs).toBe("number");
    expect(new Date(String(line.time)).toISOString()).toBe(line.time);
  });

  it("classifies RPC and tool errors with fixed labels", async () => {
    expect(rpcErrorType({ code: -32600 })).toBe("invalid_request");
    expect(rpcErrorType({ code: -32601 })).toBe("method_not_found");
    expect(rpcErrorType({ code: -32602 })).toBe("invalid_params");
    expect(rpcErrorType({ code: -32603 })).toBe("internal_error");
    expect(rpcErrorType({ code: -32000 })).toBe("rpc_error");

    const recorded: Array<[string, string]> = [];
    await markToolOutput(
      Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad" } }),
      (outcome, type) => {
        recorded.push([outcome, type]);
      },
    );
    await markToolOutput(
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: { isError: true, content: [{ type: "text", text: "Nope." }] },
      }),
      (outcome, type) => {
        recorded.push([outcome, type]);
      },
    );
    expect(recorded).toEqual([
      ["tool_error", "invalid_params"],
      ["tool_error", "tool_error"],
    ]);
  });
});
