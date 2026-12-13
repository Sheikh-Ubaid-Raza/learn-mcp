import { z } from "zod";
import type { QueryExecutor } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

export interface CompanySettings {
  orgId: string;
  currency: string;
  fiscalYearStart: number;
  salesThreshold: number;
}

export const UpdateCompanySettingsInputSchema = z
  .object({
    currency: z
      .string()
      .trim()
      .length(3, "Currency must be a 3-letter ISO code (e.g. USD, PKR, EUR).")
      .transform((v) => v.toUpperCase())
      .optional(),
    fiscalYearStart: z
      .number()
      .int()
      .min(1)
      .max(12)
      .describe("Month number (1-12) when the company's fiscal year starts.")
      .optional(),
    salesThreshold: z
      .number()
      .min(0)
      .max(100_000_000)
      .describe("Minimum order/sales threshold used for alerts and reporting.")
      .optional(),
  })
  .refine(
    (v) =>
      v.currency !== undefined ||
      v.fiscalYearStart !== undefined ||
      v.salesThreshold !== undefined,
    { message: "Provide at least one setting to update." },
  );

export type UpdateCompanySettingsInput = z.infer<
  typeof UpdateCompanySettingsInputSchema
>;

export type WithTenantDb = <T>(
  fn: (db: QueryExecutor) => Promise<T>,
) => Promise<T>;

const SETTINGS_CACHE_TTL_SECONDS = 300;

export function defaultCompanySettings(orgId: string): CompanySettings {
  return {
    orgId,
    currency: "USD",
    fiscalYearStart: 1,
    salesThreshold: 1000,
  };
}

export async function getCompanySettings(
  kv: KVNamespace | undefined,
  ctx: Pick<TenantContext, "orgId">,
  withDb: WithTenantDb,
): Promise<{ settings: CompanySettings; cacheHit: boolean }> {
  const key = tenantKey(ctx, "settings");
  if (kv) {
    const cached = await kv.get<CompanySettings>(key, "json");
    if (cached && cached.orgId === ctx.orgId) {
      return { settings: cached, cacheHit: true };
    }
  }

  const row = await withDb(async (db) => {
    const res = await db.query<{
      org_id: string;
      currency: string;
      fiscal_year_start: number;
      sales_threshold: number;
    }>(
      `SELECT org_id, currency, fiscal_year_start, sales_threshold::float8 AS sales_threshold
       FROM company_settings
       WHERE org_id = $1
       LIMIT 1`,
      [ctx.orgId],
    );
    return res.rows[0];
  });

  const settings: CompanySettings = row
    ? {
        orgId: row.org_id,
        currency: row.currency,
        fiscalYearStart: row.fiscal_year_start,
        salesThreshold: Number(row.sales_threshold),
      }
    : defaultCompanySettings(ctx.orgId);

  if (kv) {
    await kv.put(key, JSON.stringify(settings), {
      expirationTtl: SETTINGS_CACHE_TTL_SECONDS,
    });
  }

  return { settings, cacheHit: false };
}

export async function updateCompanySettings(
  kv: KVNamespace | undefined,
  ctx: Pick<TenantContext, "orgId">,
  withDb: WithTenantDb,
  input: UpdateCompanySettingsInput,
): Promise<CompanySettings> {
  const defaults = defaultCompanySettings(ctx.orgId);

  const updated = await withDb(async (db) => {
    const res = await db.query<{
      org_id: string;
      currency: string;
      fiscal_year_start: number;
      sales_threshold: number;
    }>(
      `INSERT INTO company_settings (
         org_id, currency, fiscal_year_start, sales_threshold, updated_at
       )
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (org_id) DO UPDATE SET
         currency = COALESCE($5, company_settings.currency),
         fiscal_year_start = COALESCE($6, company_settings.fiscal_year_start),
         sales_threshold = COALESCE($7, company_settings.sales_threshold),
         updated_at = now()
       RETURNING org_id, currency, fiscal_year_start, sales_threshold::float8 AS sales_threshold`,
      [
        ctx.orgId,
        input.currency ?? defaults.currency,
        input.fiscalYearStart ?? defaults.fiscalYearStart,
        input.salesThreshold ?? defaults.salesThreshold,
        input.currency ?? null,
        input.fiscalYearStart ?? null,
        input.salesThreshold ?? null,
      ],
    );
    return res.rows[0];
  });

  const key = tenantKey(ctx, "settings");
  if (kv) {
    await kv.delete(key);
  }

  return {
    orgId: updated.org_id,
    currency: updated.currency,
    fiscalYearStart: updated.fiscal_year_start,
    salesThreshold: Number(updated.sales_threshold),
  };
}
