import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { MODEL_TOOLS } from "../scripts/evals";
import {
  readCompanyPlaybook,
  renderCompanyPlaybookSkill,
  updateCompanyPlaybook,
} from "../src/company-playbook";
import {
  SHARED_SKILL_TOOLS,
  SKILL_URIS,
  getReorderReviewGuideText,
  registerStockroomSkills,
} from "../src/skills";
import { createMigratedTestPg } from "./pglite-helper";

describe("Extra 2: Skills over MCP and plain-tool fallbacks", () => {
  it("every tool named in SHARED_SKILL_TOOLS exists in MODEL_TOOLS", () => {
    const known = new Set<string>(MODEL_TOOLS);
    for (const tool of SHARED_SKILL_TOOLS) {
      expect(known.has(tool)).toBe(true);
    }
  });

  it("provides plain-tool fallback guide and tenant-isolated company playbook", async () => {
    const handle = await createMigratedTestPg();
    try {
      const guide = getReorderReviewGuideText();
      expect(guide).toContain("Weekly Reorder Review");
      expect(guide).toContain("Weekly Reorder Review Summary");

      await handle.asTenant("org_one", (tx) =>
        updateCompanyPlaybook(
          tx,
          { orgId: "org_one", userId: "mgr_1" },
          {
            reorderPolicy: "Order only in multiples of 50.",
            preferredLeadBufferDays: 4,
          },
        ),
      );

      const one = await handle.asTenant("org_one", (tx) =>
        readCompanyPlaybook(tx, "org_one"),
      );
      const two = await handle.asTenant("org_two", (tx) =>
        readCompanyPlaybook(tx, "org_two"),
      );

      expect(one.reorderPolicy).toBe("Order only in multiples of 50.");
      expect(one.preferredLeadBufferDays).toBe(4);
      expect(two.reorderPolicy).not.toContain("multiples of 50");

      const skillMd = renderCompanyPlaybookSkill(one);
      expect(skillMd).toContain("Company Inventory Playbook");
      expect(skillMd).toContain("multiples of 50");

      const server = new McpServer({ name: "test", version: "1.0.0" }, { capabilities: {} });
      const ext = registerStockroomSkills(
        server,
        () => ({
          orgId: "org_one",
          userId: "mgr_1",
          role: "admin",
          tier: "shared",
          databaseBinding: "HYPERDRIVE",
          requestId: "req_1",
        }),
        (fn) => handle.asTenant("org_one", fn),
      );
      expect(ext).toBeDefined();
      expect(SKILL_URIS.weeklyReorderReview).toBe("skill://weekly-reorder-review/SKILL.md");
    } finally {
      await handle.close();
    }
  });
});
