import { describe, expect, it } from "vitest";
import { makeEnvelope, parseEnvelope, tenantKey, tenantObjectName } from "../src/tenant";

describe("tenantKey: Workers KV keys always start with the company", () => {
  it("builds org:<orgId>:<parts>", () => {
    expect(tenantKey({ orgId: "orgA" }, "settings")).toBe("org:orgA:settings");
    expect(tenantKey({ orgId: "orgA" }, "user", "u1", "draft")).toBe("org:orgA:user:u1:draft");
  });

  it("gives two companies keys that can never overlap, whatever the parts", () => {
    const a = tenantKey({ orgId: "orgA" }, "settings");
    const b = tenantKey({ orgId: "orgB" }, "settings");
    expect(a).not.toBe(b);
    // A list with company A's prefix returns none of company B's keys.
    expect(b.startsWith("org:orgA:")).toBe(false);
  });

  it("refuses a company id that could make one prefix match another's keys", () => {
    for (const orgId of ["a:b", "orgA:user:x", "", "a b", "../x", "x".repeat(65), "a*"]) {
      expect(() => tenantKey({ orgId }, "settings"), orgId).toThrow();
    }
  });

  it("refuses an empty list of parts and parts with odd characters", () => {
    expect(() => tenantKey({ orgId: "orgA" })).toThrow();
    for (const part of ["", "a b", "a/b", "a*", "x".repeat(81), "line\nbreak"]) {
      expect(() => tenantKey({ orgId: "orgA" }, part), JSON.stringify(part)).toThrow();
    }
  });
});

describe("tenantObjectName: Durable Object names (step 11)", () => {
  const ctx = { orgId: "orgA", userId: "userB", role: "member" as const };

  it("names one person's state by company AND user", () => {
    expect(tenantObjectName(ctx)).toBe("org:orgA:user:userB");
  });

  it("names company-wide state by company only", () => {
    expect(tenantObjectName(ctx, "company")).toBe("org:orgA");
  });

  it("is different for different people and different companies", () => {
    expect(tenantObjectName({ ...ctx, userId: "userC" })).not.toBe(tenantObjectName(ctx));
    expect(tenantObjectName({ ...ctx, orgId: "orgZ" })).not.toBe(tenantObjectName(ctx));
  });

  it("refuses unsafe ids", () => {
    expect(() => tenantObjectName({ ...ctx, userId: "u:org:other" })).toThrow();
    expect(() => tenantObjectName({ ...ctx, orgId: "" })).toThrow();
  });
});

describe("TenantEnvelope: what background work carries (steps 12 to 16)", () => {
  const ctx = { orgId: "orgA", userId: "userB", role: "admin" as const };

  it("holds only the company, the user and the request", () => {
    expect(makeEnvelope(ctx, "req-123")).toEqual({ orgId: "orgA", userId: "userB", requestId: "req-123" });
  });

  it("does not carry the role: whoever handles the work looks it up again", () => {
    expect(Object.keys(makeEnvelope(ctx, "r1"))).not.toContain("role");
  });

  it("survives a round trip through JSON (a queue message, a Workflow parameter)", () => {
    const sent = JSON.parse(JSON.stringify(makeEnvelope(ctx, "r1")));
    expect(parseEnvelope(sent)).toEqual({ orgId: "orgA", userId: "userB", requestId: "r1" });
  });

  it("refuses anything else: extra fields, missing fields, unsafe ids, non-objects", () => {
    expect(() => parseEnvelope({ orgId: "orgA", userId: "userB", requestId: "r1", role: "admin" })).toThrow();
    expect(() => parseEnvelope({ orgId: "orgA", userId: "userB" })).toThrow();
    expect(() => parseEnvelope({ orgId: "a:b", userId: "userB", requestId: "r1" })).toThrow();
    for (const bad of [null, undefined, "orgA", 42, []]) expect(() => parseEnvelope(bad)).toThrow();
  });
});
