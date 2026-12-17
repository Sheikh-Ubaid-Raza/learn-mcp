import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

export const MODEL_TOOLS = [
  "list_stock",
  "list_suppliers",
  "record_stock_movement",
  "open_reorder_form",
  "list_purchase_orders",
  "get_purchase_order",
  "create_purchase_order",
  "approve_purchase_order",
  "receive_purchase_order",
  "cancel_purchase_order",
  "get_inventory_kpis",
  "list_my_companies",
  "list_company_members",
  "invite_member",
  "remove_member",
  "search_supplier_terms",
  "find_products_by_meaning",
  "add_supplier_document",
  "get_reorder_review_guide",
  "get_company_playbook",
  "update_company_playbook",
  "add_to_po_draft",
  "view_po_draft",
  "clear_po_draft",
  "submit_po_draft",
  "import_inventory_csv",
  "get_import_status",
] as const;

const READ_ONLY_TOOLS = new Set<string>([
  "list_stock",
  "list_suppliers",
  "open_reorder_form",
  "list_purchase_orders",
  "get_purchase_order",
  "get_inventory_kpis",
  "list_my_companies",
  "list_company_members",
  "search_supplier_terms",
  "find_products_by_meaning",
  "get_reorder_review_guide",
  "get_company_playbook",
  "view_po_draft",
  "get_import_status",
]);

const EvalPromptSchema = z.object({
  id: z.string().min(1),
  persona: z.enum(["staff", "manager"]),
  prompt: z.string().min(5),
  expectedTool: z.enum(MODEL_TOOLS),
  expectedScreen: z.enum(["stock-table", "reorder-form", "po-card", "kpi-dashboard", "none"]),
  connector: z.boolean(),
});

export async function loadEvalPrompts() {
  const raw = await readFile(resolve(process.cwd(), "evals/prompts.json"), "utf8");
  const list = z.array(EvalPromptSchema).min(25).parse(JSON.parse(raw));
  for (const item of list) {
    if (item.connector && !READ_ONLY_TOOLS.has(item.expectedTool)) {
      throw new Error(`Eval ${item.id} marks write tool ${item.expectedTool} as connector:true.`);
    }
  }
  return list;
}

async function main() {
  const prompts = await loadEvalPrompts();
  if (process.argv.includes("--validate")) {
    const connectorCount = prompts.filter((p) => p.connector).length;
    console.log(
      `Validated ${prompts.length} eval cases, ${MODEL_TOOLS.length} model-visible tools, ${connectorCount} read-only connector cases (0 API calls).`,
    );
    return;
  }

  console.log(
    "Live API evals are disabled by default to avoid paid API usage. Use --validate for offline schema verification or run manual evals in evals/results-manual.md.",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
