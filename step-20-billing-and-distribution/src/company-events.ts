import { DurableObject } from "cloudflare:workers";
import type { Occurrence, EventQueueMessage } from "./events";
import { sendWebhook } from "./event-webhooks";
import { resolveTenantContext } from "./tenant";

export interface EventSubscription {
  id: string; orgId: string; userId: string; name: Occurrence["name"];
  url: string; secret: string; expiresAt: number; afterPosition: string;
}

/** One object named org:<verified orgId>; strongly consistent company-wide fan-out. */
export class CompanyEvents extends DurableObject<Env> {
  private async checkOrg(orgId: string) {
    await this.ctx.storage.transaction(async (txn) => {
      const stored = await txn.get<string>("org");
      if (stored && stored !== orgId) throw new Error("Company mismatch.");
      await txn.put("org", orgId);
    });
  }
  async subscribe(record: EventSubscription): Promise<void> {
    await this.checkOrg(record.orgId);
    await this.ctx.storage.transaction(async (txn) => {
      const records = await txn.list<EventSubscription>({ prefix: "sub:" });
      const existing = records.get(`sub:${record.id}`);
      const own = [...records.values()].filter((s) => s.userId === record.userId && s.expiresAt > Date.now());
      if (!existing && own.length >= 10) throw new Error("At most ten active subscriptions per member.");
      if (!existing && records.size >= 100) throw new Error("Company subscription limit reached.");
      await txn.put(`sub:${record.id}`, record);
    });
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }
  async unsubscribe(orgId: string, userId: string, id: string) {
    await this.checkOrg(orgId);
    const existing = await this.ctx.storage.get<EventSubscription>(`sub:${id}`);
    if (existing?.userId === userId) await this.ctx.storage.delete(`sub:${id}`);
  }
  async deliver(message: EventQueueMessage, occurrence: Occurrence, position: string): Promise<void> {
    await this.checkOrg(message.envelope.orgId);
    const subscriptions = await this.ctx.storage.list<EventSubscription>({ prefix: "sub:" });
    for (const [key, sub] of subscriptions) {
      if (sub.expiresAt <= Date.now()) { await this.ctx.storage.delete(key); continue; }
      if (sub.orgId !== message.envelope.orgId || sub.name !== occurrence.name || BigInt(position) <= BigInt(sub.afterPosition)) continue;
      const deliveredKey = `sent:${sub.id}:${occurrence.eventId}`;
      if (await this.ctx.storage.get(deliveredKey)) continue;
      // Never trust the role/membership captured at subscription time.
      const member = await resolveTenantContext(this.env.DB, { sub: sub.userId, org_id: sub.orgId }, message.envelope.requestId);
      if (!member.ok) { await this.ctx.storage.delete(key); continue; }
      const actor = await resolveTenantContext(this.env.DB, { sub: message.envelope.userId, org_id: sub.orgId }, message.envelope.requestId);
      if (!actor.ok) return;
      const response = await sendWebhook(sub.url, sub.secret, occurrence.eventId, JSON.stringify(occurrence), sub.id);
      if (response.status === 410) { await this.ctx.storage.delete(key); continue; }
      if (!response.ok) { await response.body?.cancel(); throw new Error("Event webhook delivery failed; retry queued."); }
      await response.body?.cancel();
      await this.ctx.storage.put(deliveredKey, Date.now());
      if (occurrence.name === "sales.threshold_reached") {
        const data = occurrence.data as { month: string };
        await this.ctx.storage.put(`threshold:${data.month}`, occurrence.eventId);
      }
    }
  }
  async alarm() {
    const now = Date.now();
    for (const [key, sub] of await this.ctx.storage.list<EventSubscription>({ prefix: "sub:" })) {
      if (sub.expiresAt <= now) await this.ctx.storage.delete(key);
    }
    for (const [key, sentAt] of await this.ctx.storage.list<number>({ prefix: "sent:" })) {
      if (sentAt < now - 24 * 3600_000) await this.ctx.storage.delete(key);
    }
    if ((await this.ctx.storage.list({ prefix: "sub:", limit: 1 })).size) await this.ctx.storage.setAlarm(now + 60_000);
  }
}
