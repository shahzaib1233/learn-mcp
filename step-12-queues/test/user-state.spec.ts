import { env } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { DRAFT_TTL_MS, MAX_LINES, MAX_QUANTITY, RATE_LIMIT, RATE_WINDOW_MS, UserState } from "../src/user-state";

// The Durable Object on its own: what it holds and the rules it enforces, with no model, no database and no sign-in.
// (The tools that use it are tested in draft.spec.ts.)

const stubFor = (orgId: string, userId: string, role: "member" | "admin" = "member") =>
  env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName({ orgId, userId, role })));

let counter = 0;
/** A stub for a name nobody has used, so tests do not see each other's state. */
const fresh = () => stubFor(`org${++counter}x${crypto.randomUUID().slice(0, 6)}`, `user${counter}`);

describe("naming: whose object is it", () => {
  it("is named from the company and the user", () => {
    expect(tenantObjectName({ orgId: "orgA", userId: "userB", role: "member" })).toBe("org:orgA:user:userB");
  });

  it("gives the same user id in two companies two different objects that never share state", async () => {
    const inA = stubFor("companyA", "same-user");
    const inB = stubFor("companyB", "same-user");
    expect(inA.id.toString()).not.toBe(inB.id.toString());
    const added = await inA.addLine(1, 5, 3);
    expect(added.ok).toBe(true);
    expect(await inB.getDraft()).toBeNull();
    // ... and the other way round, and for another user in the same company.
    await inB.addLine(2, 6, 1);
    expect((await inA.getDraft())!.customerId).toBe(1);
    expect(await stubFor("companyA", "someone-else").getDraft()).toBeNull();
  });

  it("gives the same name the same object every time", async () => {
    const one = stubFor("companyC", "u1");
    await one.addLine(1, 1, 2);
    const again = stubFor("companyC", "u1");
    expect(again.id.toString()).toBe(one.id.toString());
    expect((await again.getDraft())!.items).toEqual([{ productId: 1, quantity: 2 }]);
  });
});

describe("the draft", () => {
  it("starts empty, and the first add fixes the customer and makes a submission id", async () => {
    const stub = fresh();
    expect(await stub.getDraft()).toBeNull();
    const result = await stub.addLine(7, 3, 2);
    expect(result.ok).toBe(true);
    const draft = (await stub.getDraft())!;
    expect(draft.customerId).toBe(7);
    expect(draft.items).toEqual([{ productId: 3, quantity: 2 }]);
    expect(draft.submissionId).toMatch(/^[a-f0-9]{32}$/);
  });

  it("adds up the quantity of a product that is already there, and keeps the same submission id", async () => {
    const stub = fresh();
    const first = (await stub.addLine(1, 3, 2)) as { ok: true; draft: { submissionId: string } };
    await stub.addLine(1, 3, 5);
    await stub.addLine(1, 4, 1);
    const draft = (await stub.getDraft())!;
    expect(draft.items).toEqual([{ productId: 3, quantity: 7 }, { productId: 4, quantity: 1 }]);
    expect(draft.submissionId).toBe(first.draft.submissionId);
  });

  it("refuses a second customer, so a draft is never a mix of two orders", async () => {
    const stub = fresh();
    await stub.addLine(1, 3, 1);
    const result = await stub.addLine(2, 3, 1);
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toContain("clear_draft");
    expect((await stub.getDraft())!.customerId).toBe(1);
  });

  it("refuses bad numbers and keeps what it had", async () => {
    const stub = fresh();
    await stub.addLine(1, 3, 1);
    for (const [customer, product, quantity] of [[0, 3, 1], [1, 0, 1], [1.5, 3, 1], [1, 3.5, 1], [1, 3, 0], [1, 3, -2], [1, 3, 1.5], [1, 3, MAX_QUANTITY + 1], [Number.NaN, 3, 1]] as const) {
      expect((await stub.addLine(customer, product, quantity)).ok, `${customer},${product},${quantity}`).toBe(false);
    }
    expect((await stub.getDraft())!.items).toEqual([{ productId: 3, quantity: 1 }]);
  });

  it("stops a line at the maximum quantity and the draft at the maximum number of products", async () => {
    const stub = fresh();
    expect((await stub.addLine(1, 1, MAX_QUANTITY)).ok).toBe(true);
    expect(((await stub.addLine(1, 1, 1)) as { error: string }).error).toContain(`${MAX_QUANTITY}`);
    for (let product = 2; product <= MAX_LINES; product++) expect((await stub.addLine(1, product, 1)).ok).toBe(true);
    expect((await stub.getDraft())!.items).toHaveLength(MAX_LINES);
    const over = await stub.addLine(1, MAX_LINES + 1, 1);
    expect(over).toMatchObject({ ok: false });
    // A product already in the draft can still be added to when the draft is full.
    expect((await stub.addLine(1, 2, 1)).ok).toBe(true);
  });

  it("is cleared by clearDraft, which says whether there was a draft", async () => {
    const stub = fresh();
    expect(await stub.clearDraft()).toBe(false);
    const first = (await stub.addLine(1, 1, 1)) as { ok: true; draft: { submissionId: string } };
    expect(await stub.clearDraft()).toBe(true);
    expect(await stub.getDraft()).toBeNull();
    // After clearing, another customer is allowed again, with a NEW submission id.
    const second = (await stub.addLine(9, 1, 1)) as { ok: true; draft: { submissionId: string } };
    expect(second.ok).toBe(true);
    expect(second.draft.submissionId).not.toBe(first.draft.submissionId);
  });

  it("survives the object being removed from memory: the storage is what counts", async () => {
    const stub = fresh();
    await stub.addLine(1, 8, 4);
    await evictDurableObject(stub);
    expect((await stub.getDraft())!.items).toEqual([{ productId: 8, quantity: 4 }]);
  });

  it("does not lose a line when many adds arrive at the same moment (one at a time inside the object)", async () => {
    const stub = fresh();
    await Promise.all(Array.from({ length: 10 }, () => stub.addLine(1, 5, 1)));
    expect((await stub.getDraft())!.items).toEqual([{ productId: 5, quantity: 10 }]);
    const other = fresh();
    await Promise.all(Array.from({ length: 10 }, (_, i) => other.addLine(1, i + 1, 1)));
    expect((await other.getDraft())!.items).toHaveLength(10);
  });
});

describe("the rate limit", () => {
  const t0 = 1_800_000_000_000;

  it("lets 20 calls through in a minute and refuses the 21st, with the seconds to wait", async () => {
    const stub = fresh();
    for (let i = 0; i < RATE_LIMIT; i++) {
      const r = await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + i * 100);
      expect(r, `call ${i + 1}`).toMatchObject({ allowed: true, remaining: RATE_LIMIT - 1 - i });
    }
    const blocked = await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 2000);
    expect(blocked.allowed).toBe(false);
    // The first call (at t0) leaves the window at t0 + 60 s: 58 seconds after the 21st call at t0 + 2 s.
    expect(blocked).toMatchObject({ retryAfterSeconds: 58 });
  });

  it("does not count a refused call, and lets calls through again as old ones leave the window", async () => {
    const stub = fresh();
    for (let i = 0; i < RATE_LIMIT; i++) await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + i * 1000);
    for (let i = 0; i < 5; i++) expect((await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 25_000)).allowed).toBe(false);
    // 60.5 s after the first call, exactly one slot has opened (the first call has left the window): the refused calls above used none.
    expect((await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 60_500)).allowed).toBe(true);
    expect((await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 60_600)).allowed).toBe(false);
    // Much later everything has left the window.
    expect(await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 10 * 60_000)).toMatchObject({ allowed: true, remaining: RATE_LIMIT - 1 });
  });

  it("is a sliding window, not a clock minute: 20 at the end of one minute and 20 at the start of the next are refused", async () => {
    const stub = fresh();
    for (let i = 0; i < RATE_LIMIT; i++) await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 59_000);
    expect((await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 61_000)).allowed).toBe(false);
    expect((await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, t0 + 119_001)).allowed).toBe(true);
  });

  it("counts each user on their own", async () => {
    const heavy = fresh();
    const light = fresh();
    for (let i = 0; i < RATE_LIMIT + 5; i++) await heavy.takeToken();
    expect((await heavy.takeToken()).allowed).toBe(false);
    expect((await light.takeToken()).allowed).toBe(true);
  });

  it("cannot be beaten by many calls at once: exactly 20 get through", async () => {
    const stub = fresh();
    const results = await Promise.all(Array.from({ length: 40 }, () => stub.takeToken()));
    expect(results.filter((r) => r.allowed)).toHaveLength(RATE_LIMIT);
    expect(results.filter((r) => !r.allowed)).toHaveLength(20);
  });

  it("keeps counting after the object was removed from memory", async () => {
    const stub = fresh();
    for (let i = 0; i < RATE_LIMIT; i++) await stub.takeToken();
    await evictDurableObject(stub);
    expect((await stub.takeToken()).allowed).toBe(false);
  });
});

describe("the alarm", () => {
  it("is set when a draft is made, for 24 hours after the last change", async () => {
    const stub = fresh();
    const before = Date.now();
    await stub.addLine(1, 1, 1);
    const alarm = await runInDurableObject(stub, async (_instance: UserState, state) => state.storage.getAlarm());
    expect(alarm).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
    expect(alarm).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS);
  });

  it("moves the alarm later each time the draft changes", async () => {
    const stub = fresh();
    await stub.addLine(1, 1, 1, Date.now() - 3 * 60 * 60 * 1000);
    const first = await runInDurableObject(stub, async (_i: UserState, state) => state.storage.getAlarm());
    await stub.addLine(1, 2, 1);
    const second = await runInDurableObject(stub, async (_i: UserState, state) => state.storage.getAlarm());
    expect(second!).toBeGreaterThan(first!);
  });

  // An alarm set in the past goes off at once, so these tests make an ordinary draft (alarm in the future) and then age it
  // by rewriting when it was last changed, which is exactly the situation after a quiet day.
  const age = (stub: DurableObjectStub<UserState>, ageMs: number) =>
    runInDurableObject(stub, async (_i: UserState, state) => {
      const draft = (await state.storage.get<{ updatedAt: number }>("draft"))!;
      draft.updatedAt = Date.now() - ageMs;
      await state.storage.put("draft", draft);
    });

  it("deletes a draft that nobody touched for 24 hours, and sets no further alarm", async () => {
    const stub = fresh();
    await stub.addLine(1, 1, 1);
    await age(stub, DRAFT_TTL_MS + 1000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
    expect(await runInDurableObject(stub, async (_i: UserState, state) => state.storage.getAlarm())).toBeNull();
  });

  it("leaves a draft touched more recently alone, and sets the alarm for when it will be a day old", async () => {
    const stub = fresh();
    await stub.addLine(1, 1, 1);
    await age(stub, 2 * 60 * 60 * 1000);
    const touched = await runInDurableObject(stub, async (_i: UserState, state) => (await state.storage.get<{ updatedAt: number }>("draft"))!.updatedAt);
    await runDurableObjectAlarm(stub);
    expect(await stub.getDraft()).not.toBeNull();
    const next = await runInDurableObject(stub, async (_i: UserState, state) => state.storage.getAlarm());
    expect(next).toBe(touched + DRAFT_TTL_MS);
  });

  it("also forgets old rate-limit entries, so an idle user leaves nothing behind", async () => {
    const stub = fresh();
    await stub.takeToken(RATE_LIMIT, RATE_WINDOW_MS, Date.now() - 10 * 60_000);
    await stub.addLine(1, 1, 1);
    await age(stub, DRAFT_TTL_MS + 1000);
    await runDurableObjectAlarm(stub);
    const keys = await runInDurableObject(stub, async (_i: UserState, state) => [...(await state.storage.list()).keys()]);
    expect(keys).toEqual([]);
  });
});
