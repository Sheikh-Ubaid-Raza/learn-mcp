import type { McpServer } from "@modelcontextprotocol/server";
import {
  skillEntry,
  SkillsExtension,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import {
  readCompanyPlaybook,
  renderCompanyPlaybookSkill,
  type WithTenantDb,
} from "./company-playbook";
import type { TenantContext } from "./tenant";
import weeklyReorderReviewMd from "./skills/weekly-reorder-review/SKILL.md?raw";
import reviewTemplateMd from "./skills/weekly-reorder-review/references/review-template.md?raw";

const BASE_URI = "skill://";

export const SKILL_URIS = {
  weeklyReorderReview: `${BASE_URI}weekly-reorder-review/SKILL.md`,
  weeklyReorderReviewTemplate: `${BASE_URI}weekly-reorder-review/references/review-template.md`,
  companyPlaybook: `${BASE_URI}company-playbook/SKILL.md`,
} as const;

export const SHARED_SKILL_TOOLS = [
  "get_company_playbook",
  "list_stock",
  "get_inventory_kpis",
  "search_supplier_terms",
  "add_to_po_draft",
  "view_po_draft",
  "submit_po_draft",
  "open_reorder_form",
  "create_purchase_order",
] as const;

const SHARED_SKILL_FOLDER = "weekly-reorder-review";
const SHARED_SKILL_FILES: Record<string, string> = {
  "SKILL.md": weeklyReorderReviewMd,
  "references/review-template.md": reviewTemplateMd,
};

let sharedSkillEntry: Promise<Skill> | undefined;

function getSharedSkill(): Promise<Skill> {
  sharedSkillEntry ??= skillEntry(SHARED_SKILL_FOLDER, SHARED_SKILL_FILES, {
    baseUri: BASE_URI,
  });
  return sharedSkillEntry;
}

export function getReorderReviewGuideText(): string {
  return `${weeklyReorderReviewMd}\n\n---\n\n${reviewTemplateMd}`;
}

function mimeTypeFor(path: string): string {
  return path.endsWith(".md") ? "text/markdown" : "text/plain";
}

interface Page {
  skills: Skill[];
  files: Map<string, string>;
}

async function buildCallerSkillsPage(
  tenant: TenantContext,
  withTenantDb: WithTenantDb,
): Promise<Page> {
  const shared = await getSharedSkill();
  const playbook = await withTenantDb((db) =>
    readCompanyPlaybook(db, tenant.orgId),
  );
  const playbookMd = renderCompanyPlaybookSkill(playbook);
  const companySkill = await skillEntry(
    "company-playbook",
    { "SKILL.md": playbookMd },
    { baseUri: BASE_URI },
  );

  const files = new Map<string, string>();
  for (const [relPath, text] of Object.entries(SHARED_SKILL_FILES)) {
    files.set(`${BASE_URI}${SHARED_SKILL_FOLDER}/${relPath}`, text);
  }
  files.set(SKILL_URIS.companyPlaybook, playbookMd);

  return {
    skills: [shared, companySkill],
    files,
  };
}

export function registerStockroomSkills(
  server: McpServer,
  getTenant: () => TenantContext,
  withTenantDb: WithTenantDb,
): SkillsExtension {
  let cachedPage: Promise<Page> | undefined;
  const buildPage = () => {
    cachedPage ??= buildCallerSkillsPage(getTenant(), withTenantDb);
    return cachedPage;
  };

  const source: SkillSource = {
    async list() {
      const { skills } = await buildPage();
      return { skills };
    },
    async get(uri: string) {
      const { skills } = await buildPage();
      return skills.find((skill) => skill.uri === uri);
    },
    async read(uri: string): Promise<SkillReadResult | undefined> {
      const { files } = await buildPage();
      const text = files.get(uri);
      if (text === undefined) return undefined;
      return { text, mimeType: mimeTypeFor(uri) };
    },
    async listResources() {
      const shared = await getSharedSkill();
      return [
        {
          uri: shared.uri,
          name: shared.frontmatter.name,
          description: shared.frontmatter.description,
          mimeType: "text/markdown",
        },
      ];
    },
  };

  const extension = new SkillsExtension({
    source,
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
  extension.attach(server);
  return extension;
}
