import { describe, expect, it } from "vitest";
import {
  activeTraceContext,
  configureTracing,
  withQueueConsumeSpan,
  withQueuePublishSpan,
  withSpan,
} from "../src/observability";

describe("Step 21 observability helpers", () => {
  it("runs spans cleanly with no-op tracing when no adapter is installed", async () => {
    configureTracing(undefined);
    expect(activeTraceContext()).toBeUndefined();

    const val = await withSpan("test.op", { "test.attr": 1 }, async (span) => {
      span.setAttribute("extra", "ok");
      return 42;
    });
    expect(val).toBe(42);

    const pub = await withQueuePublishSpan("q", { batchCount: 2 }, async () => "queued");
    expect(pub).toBe("queued");

    const cons = await withQueueConsumeSpan("q", "process", { count: 2 }, undefined, async () => "done");
    expect(cons).toBe("done");
  });
});
