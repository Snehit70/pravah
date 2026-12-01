import { describe, expect, it } from "vitest";
import { isCloudAccessBlocked, isCloudAccessRequired } from "../lib/cloudAccess";

describe("cloud access", () => {
  it("blocks only when the server enforces the gate and the account is not approved", () => {
    expect(isCloudAccessBlocked(undefined)).toBe(false);
    expect(isCloudAccessBlocked({ state: "none" })).toBe(false);
    expect(isCloudAccessBlocked({ state: "none", enforced: false })).toBe(false);
    expect(isCloudAccessBlocked({ state: "approved", enforced: true })).toBe(false);
    expect(isCloudAccessBlocked({ state: "none", enforced: true })).toBe(true);
    expect(isCloudAccessBlocked({ state: "pending", enforced: true })).toBe(true);
  });

  it("recognizes the server's refusal", () => {
    expect(isCloudAccessRequired(Object.assign(new Error("ConvexError"), { data: "cloud_access_required" }))).toBe(true);
    expect(isCloudAccessRequired(Object.assign(new Error("ConvexError"), { data: "something_else" }))).toBe(false);
    expect(isCloudAccessRequired(new Error("cloud_access_required"))).toBe(false);
    expect(isCloudAccessRequired(null)).toBe(false);
  });
});
