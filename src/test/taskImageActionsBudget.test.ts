import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueUploadGrant, reconcileCleanup, reconcileUploadAttempt, resolveTaskImage } from "../../convex/taskImageActions";
import { callHandler } from "./convexDbStub";

const auth = { getUserIdentity: vi.fn(async () => ({ tokenIdentifier: "owner-token" })) };

describe("Task-image grant budget boundary", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-08-09T06:00:00.000Z"));
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "demo-cloud");
    vi.stubEnv("CLOUDINARY_API_KEY", "public-key");
    vi.stubEnv("CLOUDINARY_API_SECRET", "server-secret");
    vi.stubEnv("CONVEX_SITE_URL", "https://combative-zebra-261.eu-west-1.convex.site");
  });

  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("refreshes stale usage before issuing a grant and blocks new grants when fresh usage closes gate", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      credits: { usage: 5, limit: 25, used_percent: 20 }, transformations: { usage: 300 }, storage: { usage: 4_000 }, bandwidth: { usage: 5_000 },
    }), { status: 200 })));
    const okMutation = vi.fn()
      .mockResolvedValueOnce({ grantsBlocked: false, warning: false, usageTrusted: true })
      .mockResolvedValueOnce({ uploadId: "u1", publicId: "p/o", issuedAt: Math.floor(Date.now() / 1000), encodingClass: "jpeg", providerAttempt: 1 })
      .mockResolvedValueOnce({ count: 1 });

    const granted = await callHandler(issueUploadGrant, {
      auth, runMutation: okMutation, runQuery: vi.fn(async () => ({ refreshRequired: true, grantsBlocked: false, usageTrusted: true })),
    }, { uploadId: "u1", requestKey: "request-1" });
    expect(granted).toMatchObject({ attempt: 1, cloudName: "demo-cloud", apiKey: "public-key" });
    expect(JSON.stringify(granted)).not.toContain("server-secret");

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      credits: { usage: 22, limit: 25, used_percent: 88 }, transformations: { usage: 10_000 }, storage: { usage: 8_000_000 }, bandwidth: { usage: 12_000_000 },
    }), { status: 200 })));
    await expect(callHandler(issueUploadGrant, {
      auth,
      runQuery: vi.fn(async () => ({ refreshRequired: true, grantsBlocked: false })),
      runMutation: vi.fn().mockResolvedValueOnce({ grantsBlocked: true, warning: true, usageTrusted: true }).mockResolvedValueOnce({ count: 1 }),
    }, { uploadId: "u1", requestKey: "request-1" })).rejects.toMatchObject({ data: { code: "usage_blocked", retryable: true } });

    const throttledFetch = vi.fn();
    vi.stubGlobal("fetch", throttledFetch);
    await expect(callHandler(issueUploadGrant, {
      auth,
      runQuery: vi.fn(async () => ({ refreshRequired: true, grantsBlocked: true, usageTrusted: false, snapshot: { lastRefreshAttemptAt: Date.now() } })),
      runMutation: vi.fn(async () => ({ count: 1 })),
    }, { uploadId: "u1", requestKey: "request-1" })).rejects.toMatchObject({ data: { code: "usage_blocked", retryable: true } });
    expect(throttledFetch).not.toHaveBeenCalled();
  });

  it("keeps fixed-variant reads open when only grants block, fails closed without authority, and tolerates diagnostics outages", async () => {
    const readyDoc = async () => ({ kind: "ready", publicId: "p/o", version: 1 });
    await expect(callHandler(resolveTaskImage, {
      auth, runQuery: vi.fn(readyDoc), runMutation: vi.fn(async () => { throw new Error("diag down"); }),
    }, { taskImageId: "i1", variant: "card" })).resolves.toMatchObject({ kind: "ready", url: expect.stringContaining("/image/authenticated/") });

    await expect(callHandler(issueUploadGrant, {
      auth,
      runQuery: vi.fn(async () => ({ refreshRequired: false, grantsBlocked: false, usageTrusted: true })),
      runMutation: vi.fn()
        .mockResolvedValueOnce({ uploadId: "u1", publicId: "p/o", issuedAt: Math.floor(Date.now() / 1000), encodingClass: "jpeg", providerAttempt: 1 })
        .mockRejectedValueOnce(new Error("diag down")),
    }, { uploadId: "u1", requestKey: "request-1" })).resolves.toMatchObject({ attempt: 1 });

    vi.stubEnv("CLOUDINARY_API_SECRET", "");
    await expect(callHandler(resolveTaskImage, {
      auth, runQuery: vi.fn(readyDoc), runMutation: vi.fn(async () => ({ count: 1 })),
    }, { taskImageId: "i1", variant: "card" })).rejects.toThrow("provider_unavailable");
  });

  it("preserves ambiguous provider assets on malformed details or stale attempts and keeps cleanup fail-closed during outages", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ resources: [{ public_id: "pid" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const runMutation = vi.fn(async () => ({ reset: true }));
    await expect(callHandler(reconcileUploadAttempt, {
      auth, runMutation,
      runQuery: vi.fn(async () => ({ uploadId: "u1", providerPublicId: "pid", providerAttempt: 1, state: "verifying" })),
    }, { uploadId: "u1", attempt: 1, restartAttempt: true })).resolves.toEqual({ status: "unknown" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    runMutation.mockClear();
    await expect(callHandler(reconcileUploadAttempt, {
      auth, runMutation,
      runQuery: vi.fn(async () => ({ uploadId: "u1", providerPublicId: "pid", providerAttempt: 1, state: "verifying" })),
    }, { uploadId: "u1", attempt: 2, restartAttempt: true })).resolves.toEqual({ status: "unknown" });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("CLOUDINARY_API_SECRET", "");
    const scheduler = { runAfter: vi.fn(async () => undefined) };
    await expect(callHandler(reconcileCleanup, {
      scheduler,
      runQuery: vi.fn(async () => [{ _id: "tomb_1", providerPublicId: "p/s" }]),
      runMutation: vi.fn().mockResolvedValueOnce({ promoted: 0 }).mockResolvedValueOnce({ failed: 0 }).mockRejectedValueOnce(new Error("diag down")),
    })).resolves.toMatchObject({ providerUnavailable: true, terminal: 0 });
    expect(scheduler.runAfter).toHaveBeenCalled();
  });
});
