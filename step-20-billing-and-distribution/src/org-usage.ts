import { DurableObject } from "cloudflare:workers";

export function usagePeriod(now = Date.now()) {
  const date = new Date(now);
  return { key: date.toISOString().slice(0, 7),
    resetAt: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString() };
}

/** One object named org:<verified orgId>, shared by all company members. */
export class OrgUsage extends DurableObject<Env> {
  async consume(limit: number, units: number, now = Date.now()) {
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(units) || units < 0)
      throw new Error("Invalid usage request.");
    const period = usagePeriod(now);
    return this.ctx.storage.transaction(async (txn) => {
      const stored = await txn.get<{ period: string; used: number }>("usage");
      const before = stored?.period === period.key ? stored.used : 0;
      const allowed = before + units <= limit;
      const used = allowed ? before + units : before;
      if (allowed && units > 0) await txn.put("usage", { period: period.key, used });
      return { allowed, used, limit, remaining: Math.max(0, limit - used), resetAt: period.resetAt };
    });
  }
}
