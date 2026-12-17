import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";
import { WRITE_LIMIT_PER_MINUTE } from "../src/user-state";

function getUserStub(orgId: string, userId: string) {
  const name = tenantObjectName({ orgId, userId }, "user");
  const ns = env.USER_STATE as unknown as DurableObjectNamespace<UserState>;
  const id = ns.idFromName(name);
  return ns.get(id);
}

describe("Extra 3: UserState SQLite Durable Object (PO drafts and rate limits)", () => {
  it("stages, updates, and conditionally clears a multi-turn PO draft", async () => {
    const stub = getUserStub("org_do_1", "user_do_1");

    const empty = await stub.getDraft();
    expect(empty.exists).toBe(false);
    expect(empty.readyToSubmit).toBe(false);

    const v1 = await stub.addToDraft({
      supplierId: "sup_apex",
      items: [{ productId: "prd_box", quantity: 20 }],
    });
    expect(v1.exists).toBe(true);
    expect(v1.readyToSubmit).toBe(true);
    expect(v1.totalUnits).toBe(20);

    const v2 = await stub.addToDraft({
      notes: "Urgent dock delivery",
      items: [{ productId: "prd_box", quantity: 10 }],
    });
    expect(v2.totalUnits).toBe(30);
    expect(v2.draft?.notes).toBe("Urgent dock delivery");

    const cleared = await stub.clearDraftIfUnchanged(v2.draft);
    expect(cleared).toBe(true);

    const after = await stub.getDraft();
    expect(after.exists).toBe(false);
  });

  it("isolates drafts and rate limits across users and companies", async () => {
    const stubA = getUserStub("org_do_a", "user_shared");
    const stubB = getUserStub("org_do_b", "user_shared");

    await stubA.addToDraft({
      supplierId: "sup_a",
      items: [{ productId: "prd_a", quantity: 5 }],
    });
    expect((await stubB.getDraft()).exists).toBe(false);

    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) {
      const dec = await stubA.checkWriteLimit();
      expect(dec.allowed).toBe(true);
    }
    const blocked = await stubA.checkWriteLimit();
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    const otherAllowed = await stubB.checkWriteLimit();
    expect(otherAllowed.allowed).toBe(true);
  });
});
