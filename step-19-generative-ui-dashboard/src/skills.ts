import type { McpServer } from "@modelcontextprotocol/server";
import {
  skillEntry,
  SkillsExtension,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import {
  readCompanyPlaybookSkillData,
  renderCompanyPlaybookSkill,
} from "./company-playbook";
import type { WithTenantDb } from "./company-settings";
import monthlySalesReviewMd from "./skills/monthly-sales-review/SKILL.md?raw";
import reviewTemplateMd from "./skills/monthly-sales-review/references/review-template.md?raw";

/**
 * Skills over MCP (io.modelcontextprotocol/skills).
 *
 * One extension per server, one source per caller. The source closes over the
 * verified tenant context, so a company is never taken from a skill request:
 * the same code serves each caller only the skills that caller may see.
 */
const BASE_URI = "skill://";

export const SKILL_URIS = {
  monthlySalesReview: `${BASE_URI}monthly-sales-review/SKILL.md`,
  monthlySalesReviewTemplate: `${BASE_URI}monthly-sales-review/references/review-template.md`,
  companyPlaybook: `${BASE_URI}company-playbook/SKILL.md`,
} as const;

/**
 * Every tool the shared skill names. A test checks that each one still exists on
 * the server, so renaming a tool cannot silently break the playbook (a skill and
 * the tools it orchestrates are versioned together).
 */
export const SHARED_SKILL_TOOLS = [
  "get_company_settings",
  "get_sales_summary",
  "list_orders",
  "compose_dashboard",
  "get_dashboard_kpis",
  "answer_business_question",
  "search_sales_policy",
  "find_products",
  "compare_designs",
  "list_recent_events",
  "start_sales_report",
  "get_report_status",
  "open_order_form",
  "create_order",
] as const;

/** The shared skill's files, as paths under its folder. Versioned in this repo. */
const SHARED_SKILL_FOLDER = "monthly-sales-review";
const SHARED_SKILL_FILES: Record<string, string> = {
  "SKILL.md": monthlySalesReviewMd,
  "references/review-template.md": reviewTemplateMd,
};

/**
 * The shared skill holds no company data, so its entry is built once per isolate
 * and reused. Digests are computed from the served bytes by the SDK.
 */
let sharedSkillEntry: Promise<Skill> | undefined;

function getSharedSkill(): Promise<Skill> {
  sharedSkillEntry ??= skillEntry(SHARED_SKILL_FOLDER, SHARED_SKILL_FILES, {
    baseUri: BASE_URI,
  });
  return sharedSkillEntry;
}

function mimeTypeFor(path: string): string {
  return path.endsWith(".md") ? "text/markdown" : "text/plain";
}

interface Page {
  skills: Skill[];
  files: Map<string, string>;
}

/**
 * Builds both skills for one caller. The company skill is rendered from Neon
 * inside the caller's tenant transaction, so row-level security decides which
 * rows exist before a byte is rendered. Building it lazily means a caller who
 * never asks for skills never pays for the query.
 */
function createPageBuilder(options: {
  withDb: WithTenantDb;
  orgId: string;
}): () => Promise<Page> {
  let page: Promise<Page> | undefined;

  return () => {
    page ??= (async () => {
      const data = await readCompanyPlaybookSkillData(
        options.withDb,
        options.orgId,
      );

      const companyFiles: Record<string, string> = {
        "SKILL.md": renderCompanyPlaybookSkill(data),
      };

      const [shared, company] = await Promise.all([
        getSharedSkill(),
        skillEntry("company-playbook", companyFiles, { baseUri: BASE_URI }),
      ]);

      const files = new Map<string, string>();
      for (const [path, text] of Object.entries(SHARED_SKILL_FILES)) {
        files.set(`${BASE_URI}${SHARED_SKILL_FOLDER}/${path}`, text);
      }
      files.set(
        `${BASE_URI}company-playbook/SKILL.md`,
        companyFiles["SKILL.md"] as string,
      );

      return { skills: [shared, company], files };
    })();

    return page;
  };
}

export function createStockroomSkillSource(options: {
  withDb: WithTenantDb;
  orgId: string;
}): SkillSource {
  const buildPage = createPageBuilder(options);

  return {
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
      if (text === undefined) {
        return undefined;
      }
      return { text, mimeType: mimeTypeFor(uri) };
    },

    async listResources() {
      // resources/list is a static index, so it lists the shared, company-blind
      // skill only. Building the company skill needs the database, and a slow
      // or unreachable database must not empty the widget resources a client
      // lists in the same call. The company skill is still discoverable through
      // skills/list and readable through resources/read.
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
}

/**
 * Attaches the skills extension to this request's server.
 *
 * - What the SDK does: the skills/list and skills/get handlers, the skill
 *   resource template that serves files through resources/read, the capability
 *   declaration, and the file digests and sizes.
 * - What we decide: which skills each caller sees (from the verified tenant),
 *   the cache scope (private, because the list depends on the caller), and the
 *   skill text itself.
 */
export function registerStockroomSkills(
  server: McpServer,
  options: { withDb: WithTenantDb; orgId: string },
): void {
  const source = createStockroomSkillSource(options);
  const extension = new SkillsExtension({
    source,
    // A per-company list must never be cached as public: no shared cache may
    // hand one company's playbook to another company's user.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
  extension.attach(server);
}
