import { z } from "zod";

/**
 * Step 20 tracing helpers.
 *
 * The Worker entry point injects Cloudflare's Workers tracing API once at
 * startup (src/worker-observability.ts). Keeping the adapter here lets the
 * plain Node scripts and PGlite tests use the same helpers as no-ops, without
 * importing the `cloudflare:workers` module outside the Workers runtime.
 */

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

export const TraceContextSchema = z.strictObject({
  traceId: z.string().regex(TRACE_ID),
  spanId: z.string().regex(SPAN_ID),
  traceFlags: z.number().int().min(0).max(255),
});

export type TraceContext = z.infer<typeof TraceContextSchema>;

export interface TraceSpan {
  spanContext(): { traceId: string; spanId: string; traceFlags: number };
  setAttribute(key: string, value: string | number | boolean | undefined): unknown;
  setAttributes(
    attributes: Record<string, string | number | boolean | undefined>,
  ): unknown;
  recordException(exception: { name: string; message: string }): unknown;
  setStatus(status: { code: "unset" | "ok" | "error"; message?: string }): unknown;
  addLink(link: {
    context: TraceContext;
    attributes?: Record<string, string | number | boolean | undefined>;
  }): unknown;
}

export interface TracingAdapter {
  getActiveSpan(): TraceSpan | undefined;
  enterSpan<T>(name: string, callback: (span: TraceSpan) => T): T;
}

let adapter: TracingAdapter | undefined;

/** Called once by the Worker entry point; tests may inject a synthetic adapter. */
export function configureTracing(next: TracingAdapter | undefined): void {
  adapter = next;
}

const NOOP_SPAN: TraceSpan = {
  spanContext: () => ({
    traceId: ZERO_TRACE_ID,
    spanId: ZERO_SPAN_ID,
    traceFlags: 0,
  }),
  setAttribute: () => undefined,
  setAttributes: () => undefined,
  recordException: () => undefined,
  setStatus: () => undefined,
  addLink: () => undefined,
};

export type SpanAttributes = Record<
  string,
  string | number | boolean | undefined
>;

export function traceContextFromSpanContext(
  context: { traceId: string; spanId: string; traceFlags: number } | undefined,
): TraceContext | undefined {
  if (!context) return undefined;
  if (context.traceId === ZERO_TRACE_ID || context.spanId === ZERO_SPAN_ID) {
    return undefined;
  }
  const parsed = TraceContextSchema.safeParse({
    traceId: context.traceId,
    spanId: context.spanId,
    traceFlags: context.traceFlags,
  });
  return parsed.success ? parsed.data : undefined;
}

export function parseTraceContext(value: unknown): TraceContext | undefined {
  const parsed = TraceContextSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The active span's context, or undefined when tracing is off/unsampled. */
export function activeTraceContext(): TraceContext | undefined {
  try {
    return traceContextFromSpanContext(
      adapter?.getActiveSpan()?.spanContext(),
    );
  } catch {
    return undefined;
  }
}

/** Trace ID for correlating structured logs with Workers traces. */
export function activeTraceId(): string | undefined {
  return activeTraceContext()?.traceId;
}

async function runWithSpan<T>(
  name: string,
  attributes: SpanAttributes,
  links: TraceContext[],
  fn: (span: TraceSpan) => Promise<T>,
): Promise<T> {
  if (!adapter) return fn(NOOP_SPAN);

  return adapter.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    for (const context of links) {
      span.addLink({ context, attributes: { "stockroom.link.kind": "origin" } });
    }
    try {
      const result = await fn(span);
      span.setStatus({ code: "ok" });
      return result;
    } catch (err) {
      const errorName =
        err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(err.name)
          ? err.name
          : "Error";
      // Fixed text: exception messages can carry customer data or secrets.
      span.recordException({ name: errorName, message: "operation_failed" });
      span.setStatus({ code: "error", message: "operation_failed" });
      throw err;
    }
  });
}

/**
 * Runs work inside a named span. Attributes must be fixed metadata, never
 * customer text, arguments, credentials or raw exception messages.
 */
export async function withSpan<T>(
  name: string,
  attributes: SpanAttributes,
  fn: (span: TraceSpan) => Promise<T>,
): Promise<T> {
  return runWithSpan(name, attributes, [], fn);
}

/**
 * Like withSpan, and links the new span to trace contexts carried across a
 * queue message or workflow payload so the origin is visible in one trace.
 */
export async function withLinkedSpan<T>(
  name: string,
  attributes: SpanAttributes,
  links: Array<TraceContext | undefined>,
  fn: (span: TraceSpan) => Promise<T>,
): Promise<T> {
  return runWithSpan(
    name,
    attributes,
    links.filter((link): link is TraceContext => link !== undefined),
    fn,
  );
}

/**
 * Wraps a queue send in a producer span and returns that span's context so the
 * message can carry it to the consumer (linked when the consumer runs).
 */
export async function withQueuePublishSpan<T>(
  queueName: string,
  attributes: SpanAttributes,
  fn: (trace: TraceContext | undefined) => Promise<T>,
): Promise<T> {
  return withSpan(
    "queue.publish",
    {
      "messaging.system": "cloudflare-queues",
      "messaging.destination.name": queueName,
      "messaging.operation": "publish",
      ...attributes,
    },
    (span) => fn(traceContextFromSpanContext(span.spanContext())),
  );
}

/**
 * Starts a consumer-side span for one queue message and links it to the
 * producer span that enqueued the message.
 */
export async function withQueueConsumeSpan<T>(
  queueName: string,
  operation: string,
  attributes: SpanAttributes,
  trace: TraceContext | undefined,
  fn: (span: TraceSpan) => Promise<T>,
): Promise<T> {
  return withSpan(
    "queue.consume",
    {
      "messaging.system": "cloudflare-queues",
      "messaging.destination.name": queueName,
      "messaging.operation": operation,
      ...attributes,
    },
    async (span) => {
      if (trace) {
        span.addLink({
          context: trace,
          attributes: { "messaging.link": "producer" },
        });
      }
      return fn(span);
    },
  );
}
