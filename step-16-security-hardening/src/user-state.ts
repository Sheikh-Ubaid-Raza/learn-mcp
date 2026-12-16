import { DurableObject } from "cloudflare:workers";

/**
 * Step 13 keeps Step 11's per-user Durable Object.
 *
 * One object per signed-in user (named `org:<orgId>:user:<userId>` by the
 * tenant helper) holds two pieces of short-lived state that must be exact:
 *
 * - a draft order built over several tool calls, and
 * - a fixed-window count of write-tool calls for the per-minute rate limit.
 *
 * The MCP handler itself stays stateless: this class is the only place that
 * keeps state between requests, and it is reached through a stub, never an
 * in-memory module variable.
 */

export const WRITE_LIMIT_PER_MINUTE = 20;
export const RATE_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

const DRAFT_KEY = "draft";
const RATE_KEY = "rate-limit";

export type DraftStatus = "pending" | "paid" | "refunded";

export interface DraftLine {
  productId: string;
  quantity: number;
}

export interface DraftOrder {
  /** Stable idempotency key for submit_draft: the order id is derived from it. */
  draftId: string;
  customerId: string | null;
  orderDate: string | null;
  status: DraftStatus;
  items: DraftLine[];
  createdAt: number;
  updatedAt: number;
}

export interface DraftChange {
  customerId?: string;
  orderDate?: string;
  status?: DraftStatus;
  items: DraftLine[];
}

export interface DraftView {
  exists: boolean;
  draft: DraftOrder | null;
  itemCount: number;
  totalUnits: number;
  /** When the draft is removed if nothing touches it first. */
  expiresAt: number | null;
  readyToSubmit: boolean;
  missing: string[];
}

interface RateLimitState {
  windowStart: number;
  count: number;
}

export interface WriteLimitDecision {
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
  windowStart: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export class UserState extends DurableObject<Env> {
  /** All authenticated MCP POSTs, including reads, share a separate 120/minute budget. */
  async checkRequestLimit(): Promise<{ allowed: boolean }> {
    return this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const stored = await txn.get<RateLimitState>("request-limit");
      const state = stored && now - stored.windowStart < RATE_WINDOW_MS
        ? stored : { windowStart: now, count: 0 };
      if (state.count >= 120) return { allowed: false };
      await txn.put("request-limit", { ...state, count: state.count + 1 });
      return { allowed: true };
    });
  }
  /**
   * Counts one write-tool call and allows at most 20 per user per minute.
   *
   * The read-modify-write runs in a storage transaction. Durable Object storage
   * runs transactions one at a time for this object, so two simultaneous calls
   * cannot both read the same stale count and slip past the limit.
   */
  async checkWriteLimit(): Promise<WriteLimitDecision> {
    const now = Date.now();

    return this.ctx.storage.transaction<WriteLimitDecision>(async (txn) => {
      const stored = (await txn.get<RateLimitState>(RATE_KEY)) ?? {
        windowStart: now,
        count: 0,
      };

      const windowExpired = now - stored.windowStart >= RATE_WINDOW_MS;
      const windowStart = windowExpired ? now : stored.windowStart;
      const usedBefore = windowExpired ? 0 : stored.count;
      const resetAt = windowStart + RATE_WINDOW_MS;

      if (usedBefore >= WRITE_LIMIT_PER_MINUTE) {
        return {
          allowed: false,
          limit: WRITE_LIMIT_PER_MINUTE,
          used: usedBefore,
          remaining: 0,
          windowStart,
          resetAt,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((resetAt - now) / 1000),
          ),
        };
      }

      const used = usedBefore + 1;
      await txn.put(RATE_KEY, { windowStart, count: used });

      return {
        allowed: true,
        limit: WRITE_LIMIT_PER_MINUTE,
        used,
        remaining: WRITE_LIMIT_PER_MINUTE - used,
        windowStart,
        resetAt,
        retryAfterSeconds: 0,
      };
    });
  }

  /** Reads the current user's draft without changing it. */
  async getDraft(): Promise<DraftView> {
    return draftView(await this.readDraft());
  }

  /**
   * Starts a draft or adds lines to it. Adding a product that is already in the
   * draft increases its quantity, so "add two more printers" works.
   */
  async addToDraft(change: DraftChange): Promise<DraftView> {
    const now = Date.now();

    const view = await this.ctx.storage.transaction<DraftView>(async (txn) => {
      const existing = await txn.get<DraftOrder>(DRAFT_KEY);

      const draft: DraftOrder = existing ?? {
        draftId: crypto.randomUUID().replaceAll("-", "").slice(0, 12),
        customerId: null,
        orderDate: null,
        status: "pending",
        items: [],
        createdAt: now,
        updatedAt: now,
      };

      if (change.customerId !== undefined) {
        draft.customerId = change.customerId;
      }
      if (change.orderDate !== undefined) {
        draft.orderDate = change.orderDate;
      }
      if (change.status !== undefined) {
        draft.status = change.status;
      }

      for (const line of change.items) {
        const found = draft.items.find(
          (item) => item.productId === line.productId,
        );
        if (found) {
          if (found.quantity + line.quantity > 1000) {
            throw new Error(
              `A draft line can hold at most 1000 units. ${line.productId} already has ${found.quantity}, so ${line.quantity} more is too many.`,
            );
          }
          found.quantity += line.quantity;
        } else {
          if (draft.items.length >= 50) {
            throw new Error(
              "A draft order can hold at most 50 product lines. Submit or clear this draft before adding more.",
            );
          }
          draft.items.push({
            productId: line.productId,
            quantity: line.quantity,
          });
        }
      }

      draft.updatedAt = now;
      await txn.put(DRAFT_KEY, draft);
      return draftView(draft);
    });

    // Each change restarts the 24-hour clean-up clock.
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return view;
  }

  /** Discards the draft and its alarm. Returns whether one existed. */
  async clearDraftIfUnchanged(expected: DraftOrder | null): Promise<boolean> {
    return this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<DraftOrder>(DRAFT_KEY) ?? null;
      if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
      await txn.delete(DRAFT_KEY);
      // A harmless old alarm may fire; do not delete a newer concurrent draft's alarm.
      return current !== null;
    });
  }

  async clearDraft(): Promise<boolean> {
    const existed =
      (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) !== undefined;
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return existed;
  }

  /**
   * The object sets this alarm when a draft changes. If the draft is still
   * untouched when it fires, remove it; otherwise schedule the remaining time.
   */
  async alarm(): Promise<void> {
    const draft = await this.readDraft();
    if (!draft) {
      return;
    }

    const expiresAt = draft.updatedAt + DRAFT_TTL_MS;
    const now = Date.now();
    if (now < expiresAt) {
      await this.ctx.storage.setAlarm(expiresAt);
      return;
    }

    await this.ctx.storage.delete(DRAFT_KEY);
  }

  private async readDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
  }
}

function draftView(draft: DraftOrder | null): DraftView {
  if (!draft) {
    return {
      exists: false,
      draft: null,
      itemCount: 0,
      totalUnits: 0,
      expiresAt: null,
      readyToSubmit: false,
      missing: [
        "a customer (add_to_draft with customerId)",
        "an order date (add_to_draft with orderDate)",
        "at least one product line (add_to_draft with items)",
      ],
    };
  }

  const missing: string[] = [];
  if (!draft.customerId) {
    missing.push("a customer (add_to_draft with customerId)");
  }
  if (!draft.orderDate) {
    missing.push("an order date (add_to_draft with orderDate)");
  }
  if (draft.items.length === 0) {
    missing.push("at least one product line (add_to_draft with items)");
  }

  return {
    exists: true,
    draft,
    itemCount: draft.items.length,
    totalUnits: draft.items.reduce((sum, item) => sum + item.quantity, 0),
    expiresAt: draft.updatedAt + DRAFT_TTL_MS,
    readyToSubmit: missing.length === 0,
    missing,
  };
}
