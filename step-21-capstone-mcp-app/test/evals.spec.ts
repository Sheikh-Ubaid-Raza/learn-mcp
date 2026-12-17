import { describe, expect, it } from "vitest";
import { RETRIEVAL_CASES } from "../scripts/eval-retrieval";
import { MODEL_TOOLS, loadEvalPrompts } from "../scripts/evals";

describe("Step 21 evaluation and retrieval suites", () => {
  it("validates all 25 Stockroom Inventory eval prompts offline", async () => {
    const prompts = await loadEvalPrompts();
    expect(prompts).toHaveLength(25);
    expect(MODEL_TOOLS.length).toBeGreaterThanOrEqual(25);
    const screens = new Set(prompts.map((p) => p.expectedScreen));
    expect(screens.has("stock-table")).toBe(true);
    expect(screens.has("reorder-form")).toBe(true);
    expect(screens.has("po-card")).toBe(true);
    expect(screens.has("kpi-dashboard")).toBe(true);
  });

  it("includes both cited and abstention retrieval cases", () => {
    expect(RETRIEVAL_CASES.some((c) => !c.expectAbstain)).toBe(true);
    expect(RETRIEVAL_CASES.some((c) => c.expectAbstain)).toBe(true);
  });
});
