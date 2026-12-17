import { DurableObject } from "cloudflare:workers";

/**
 * Per-user SQLite Durable Object (`org:<orgId>:user:<userId>`).
 *
 * Holds two pieces of short-lived state that must remain consistent across
 * stateless Worker isolates:
 *   1. A multi-turn purchase-order draft (`supplierId`, `notes`, `items`)
 *   2. Fixed-window per-user rate limits (120 requests/min, 20 writes/min)
 */
export const WRITE_LIMIT_PER_MINUTE = 20;
export const REQUEST_LIMIT_PER_MINUTE = 120;
export const RATE_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

const DRAFT_KEY = "po-draft";
const RATE_KEY = "rate-limit";

export interface DraftLine {
  productId: string;
  quantity: number;
}

export interface DraftPurchaseOrder {
  draftId: string;
  supplierId: string | null;
  notes: string;
  items: DraftLine[];
  createdAt: number;
  updatedAt: number;
}

export interface DraftChange {
  supplierId?: string;
  notes?: string;
  items: DraftLine[];
}

export interface DraftView {
  exists: boolean;
  draft: DraftPurchaseOrder | null;
  itemCount: number;
  totalUnits: number;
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
  async checkRequestLimit(): Promise<{ allowed: boolean }> {
    return this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const stored = await txn.get<RateLimitState>("request-limit");
      const state =
        stored && now - stored.windowStart < RATE_WINDOW_MS
          ? stored
          : { windowStart: now, count: 0 };
      if (state.count >= REQUEST_LIMIT_PER_MINUTE) {
        return { allowed: false };
      }
      await txn.put("request-limit", { ...state, count: state.count + 1 });
      return { allowed: true };
    });
  }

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
          retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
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

  async getDraft(): Promise<DraftView> {
    return draftView(await this.readDraft());
  }

  async addToDraft(change: DraftChange): Promise<DraftView> {
    const now = Date.now();

    const view = await this.ctx.storage.transaction<DraftView>(async (txn) => {
      const existing = await txn.get<DraftPurchaseOrder>(DRAFT_KEY);

      const draft: DraftPurchaseOrder = existing ?? {
        draftId: `po_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
        supplierId: null,
        notes: "",
        items: [],
        createdAt: now,
        updatedAt: now,
      };

      if (change.supplierId !== undefined) {
        draft.supplierId = change.supplierId;
      }
      if (change.notes !== undefined) {
        draft.notes = change.notes;
      }

      for (const line of change.items) {
        const found = draft.items.find(
          (item) => item.productId === line.productId,
        );
        if (found) {
          if (found.quantity + line.quantity > 10_000) {
            throw new Error(
              `A PO draft line can hold at most 10,000 units. ${line.productId} already has ${found.quantity}.`,
            );
          }
          found.quantity += line.quantity;
        } else {
          if (draft.items.length >= 25) {
            throw new Error(
              "A PO draft can hold at most 25 product lines. Submit or clear this draft before adding more.",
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

    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return view;
  }

  async clearDraftIfUnchanged(
    expected: DraftPurchaseOrder | null,
  ): Promise<boolean> {
    return this.ctx.storage.transaction(async (txn) => {
      const current = (await txn.get<DraftPurchaseOrder>(DRAFT_KEY)) ?? null;
      if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
      await txn.delete(DRAFT_KEY);
      return current !== null;
    });
  }

  async clearDraft(): Promise<boolean> {
    const existed =
      (await this.ctx.storage.get<DraftPurchaseOrder>(DRAFT_KEY)) !== undefined;
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return existed;
  }

  async alarm(): Promise<void> {
    const draft = await this.readDraft();
    if (!draft) return;

    const expiresAt = draft.updatedAt + DRAFT_TTL_MS;
    const now = Date.now();
    if (now < expiresAt) {
      await this.ctx.storage.setAlarm(expiresAt);
      return;
    }

    await this.ctx.storage.delete(DRAFT_KEY);
  }

  private async readDraft(): Promise<DraftPurchaseOrder | null> {
    return (await this.ctx.storage.get<DraftPurchaseOrder>(DRAFT_KEY)) ?? null;
  }
}

function draftView(draft: DraftPurchaseOrder | null): DraftView {
  if (!draft) {
    return {
      exists: false,
      draft: null,
      itemCount: 0,
      totalUnits: 0,
      expiresAt: null,
      readyToSubmit: false,
      missing: [
        "a supplier (add_to_po_draft with supplierId)",
        "at least one product line (add_to_po_draft with items)",
      ],
    };
  }

  const missing: string[] = [];
  if (!draft.supplierId) {
    missing.push("a supplier (add_to_po_draft with supplierId)");
  }
  if (draft.items.length === 0) {
    missing.push("at least one product line (add_to_po_draft with items)");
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
