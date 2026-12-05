import { describe, expect, it } from "vitest";
import { cloudAccessHintFor, cloudAccessView, isCloudAccessBlocked, isCloudAccessRequired } from "../lib/cloudAccess";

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

  describe("what the cloud tree shows", () => {
    const blocked = { state: "pending" as const, enforced: true };
    const open = { state: "none" as const, enforced: false };

    it("opens for no account, and follows the live answer once it arrives", () => {
      expect(cloudAccessView({ userId: null, access: undefined, hint: null, signedInThisRun: true })).toEqual({ kind: "open" });
      expect(cloudAccessView({ userId: "u", access: open, hint: { userId: "u", state: "none" }, signedInThisRun: true })).toEqual({
        kind: "open",
      });
      expect(cloudAccessView({ userId: "u", access: blocked, hint: null, signedInThisRun: false })).toEqual({
        kind: "blocked",
        requested: true,
      });
    });

    it("before the answer, keeps a turned-away account on the access screen", () => {
      expect(cloudAccessView({ userId: "u", access: undefined, hint: { userId: "u", state: "none" }, signedInThisRun: false })).toEqual(
        { kind: "blocked", requested: false },
      );
      // Another account's hint does not count.
      expect(cloudAccessView({ userId: "u", access: undefined, hint: { userId: "v", state: "none" }, signedInThisRun: false })).toEqual(
        { kind: "open" },
      );
    });

    it("before the answer, waits after a fresh sign-in but not for a restored session", () => {
      expect(cloudAccessView({ userId: "u", access: undefined, hint: null, signedInThisRun: true })).toEqual({ kind: "checking" });
      expect(cloudAccessView({ userId: "u", access: undefined, hint: null, signedInThisRun: false })).toEqual({ kind: "open" });
    });

    it("keeps a hint only for a turned-away account", () => {
      expect(cloudAccessHintFor("u", blocked)).toEqual({ userId: "u", state: "pending" });
      expect(cloudAccessHintFor("u", { state: "none", enforced: true })).toEqual({ userId: "u", state: "none" });
      expect(cloudAccessHintFor("u", open)).toBeNull();
      expect(cloudAccessHintFor("u", { state: "approved", enforced: true })).toBeNull();
    });
  });
});
