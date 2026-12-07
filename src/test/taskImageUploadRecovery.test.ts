import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/server", () => ({
  internalMutation: <T>(d: T) => d, internalQuery: <T>(d: T) => d, mutation: <T>(d: T) => d,
  query: <T>(d: T) => d, action: <T>(d: T) => d, internalAction: <T>(d: T) => d,
}));
vi.mock("../../convex/authHelpers", () => ({ requireTokenIdentifier: vi.fn(async () => "owner-a") }));
vi.mock("../../convex/taskImageProvider", () => ({
  buildDeliveryUrl: vi.fn(), buildUploadGrant: vi.fn(),
  checkProviderAssetPresence: vi.fn(async () => "present"),
  deleteProviderAsset: vi.fn(async () => "deleted"),
  fetchProviderUsage: vi.fn(), isCanonicalTaskImageSiteUrl: vi.fn(() => true), verifyProviderUploadMaster: vi.fn(),
}));

import { reconcileUploadAttempt } from "../../convex/taskImageActions";
import {
  applyUploadVerification, expireTaskImageUploadAttempt, prepareUploadGrant,
  TASK_IMAGE_UPLOAD_ATTEMPT_TIMEOUT_MS, TASK_IMAGE_UPLOAD_START_TIMEOUT_MS,
  TASK_IMAGE_VERIFICATION_TIMEOUT_MS,
} from "../../convex/taskImages";

type HandlerFn<TResult = Record<string, unknown>> = { handler: (ctx: unknown, args: Record<string, unknown>) => Promise<TResult> };
const runH = <T = Record<string, unknown>>(fn: unknown, ctx: unknown, args: Record<string, unknown>) =>
  (fn as HandlerFn<T>).handler(ctx, args);

const makeRecord = (overrides: Record<string, unknown> = {}) => ({
  _id: "upload-record-1", uploadId: "upl_12345678", ownerTokenIdentifier: "owner-a", state: "uploading",
  providerAttempt: 2, providerPublicId: "pravah-task-images/provider-id", grantIssuedAt: 1_000,
  encodingClass: "jpeg", taskImageId: "task-image-1", createdAt: 0, updatedAt: 1_000_000, ...overrides,
});

function mutationContext(record: ReturnType<typeof makeRecord>) {
  const docs = new Map<string, Record<string, unknown>>([
    [record._id, record],
    ["task-image-1", { _id: "task-image-1", state: "uploading", updatedAt: 1_000_000 }],
  ]);
  const patch = vi.fn(async (id: string, v: Record<string, unknown>) => {
    const cur = docs.get(id);
    if (cur) docs.set(id, { ...cur, ...v });
  });
  const runAfter = vi.fn(async () => "scheduled-1");
  return {
    docs, patch, runAfter,
    ctx: {
      db: {
        get: vi.fn(async (id: string) => docs.get(id) ?? null),
        query: vi.fn(() => ({ withIndex: vi.fn(() => ({ first: vi.fn(async () => docs.get(record._id) ?? null) })) })),
        patch,
      },
      scheduler: { runAfter },
    },
  };
}

describe("Task-image upload recovery", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("schedules attempt-scoped grant and verification deadlines once without extending on replay", async () => {
    const claimed = mutationContext(makeRecord({ state: "claimed", providerAttempt: 1, providerPublicId: undefined, grantIssuedAt: undefined }));
    const issuedAt = Math.floor(Date.now() / 1000);
    const grantRes = await runH<{ providerAttempt: number }>(prepareUploadGrant, claimed.ctx, {
      ownerTokenIdentifier: "owner-a", uploadId: "upl_12345678", requestKey: "grant_upl_12345678_attempt_1",
      candidatePublicId: "pravah-task-images/provider-id-2", issuedAt,
    });
    expect(grantRes.providerAttempt).toBe(2);
    expect(claimed.runAfter).toHaveBeenCalledWith(
      TASK_IMAGE_UPLOAD_ATTEMPT_TIMEOUT_MS, expect.anything(),
      expect.objectContaining({ uploadRecordId: "upload-record-1", providerAttempt: 2, expectedState: "uploading", expectedAt: issuedAt }),
    );

    const verifying = mutationContext(makeRecord({ state: "uploading", verificationStartedAt: undefined }));
    const args = {
      ownerTokenIdentifier: "owner-a", uploadId: "upl_12345678", publicId: "pravah-task-images/provider-id",
      version: 5, result: { status: "verifying", master: { format: "png", width: 800, height: 600, bytes: 1000 } },
    };
    await runH(applyUploadVerification, verifying.ctx, args);
    const startedAt = verifying.docs.get("upload-record-1")?.verificationStartedAt as number;
    expect(verifying.runAfter).toHaveBeenCalledWith(
      TASK_IMAGE_VERIFICATION_TIMEOUT_MS, expect.anything(),
      expect.objectContaining({ providerAttempt: 2, expectedState: "verifying", expectedAt: startedAt }),
    );
    await runH(applyUploadVerification, verifying.ctx, args);
    expect(verifying.runAfter).toHaveBeenCalledTimes(1);
    expect(verifying.docs.get("upload-record-1")?.verificationStartedAt).toBe(startedAt);
  });

  it("expires only matching attempt/state across verifying, grant, and claimed timeouts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000 + 11 * 60_000);
    const ver = mutationContext(makeRecord({ state: "verifying", verificationStartedAt: 2_000_000, providerAttempt: 3 }));
    expect(await runH(expireTaskImageUploadAttempt, ver.ctx, { uploadRecordId: "upload-record-1", providerAttempt: 3, expectedState: "verifying", expectedAt: 2_000_000 }))
      .toMatchObject({ expired: true, failureCode: "verification_timeout" });
    expect(ver.docs.get("task-image-1")).toMatchObject({ state: "failed", safeFailureCode: "verification_timeout", failureRetryable: true });

    const stale = mutationContext(makeRecord({ state: "verifying", verificationStartedAt: 2_000_001, providerAttempt: 4 }));
    await runH(expireTaskImageUploadAttempt, stale.ctx, { uploadRecordId: "upload-record-1", providerAttempt: 3, expectedState: "verifying", expectedAt: 2_000_000 });
    expect(stale.patch).not.toHaveBeenCalled();

    const issuedAt = Math.floor((Date.now() - TASK_IMAGE_UPLOAD_ATTEMPT_TIMEOUT_MS - 1_000) / 1_000);
    const grantTimeout = mutationContext(makeRecord({ state: "uploading", grantIssuedAt: issuedAt }));
    expect(await runH(expireTaskImageUploadAttempt, grantTimeout.ctx, { uploadRecordId: "upload-record-1", providerAttempt: 2, expectedState: "uploading", expectedAt: issuedAt }))
      .toEqual({ expired: true, failureCode: "upload_timeout" });

    const claimedAt = Date.now() - TASK_IMAGE_UPLOAD_START_TIMEOUT_MS - 1_000;
    const claimTimeout = mutationContext(makeRecord({ state: "claimed", claimedAt, providerPublicId: undefined, grantIssuedAt: undefined }));
    expect(await runH(expireTaskImageUploadAttempt, claimTimeout.ctx, { uploadRecordId: "upload-record-1", providerAttempt: 2, expectedState: "claimed", expectedAt: claimedAt }))
      .toEqual({ expired: true, failureCode: "upload_timeout" });
  });

  it("reports failed records cleanly and lets explicit restart clear absent provider objects", async () => {
    const runQuery = vi.fn(async () => ({
      uploadId: "upl_12345678", providerPublicId: "pravah-task-images/provider-id", providerAttempt: 3, state: "failed", safeFailureCode: "verification_timeout",
    }));
    expect(await runH(reconcileUploadAttempt, { runQuery }, { uploadId: "upl_12345678", attempt: 3 })).toEqual({
      status: "failed", attempt: 3, failure: { code: "verification_timeout", retryable: true },
    });

    const runMutation = vi.fn(async () => ({ reset: true }));
    expect(await runH(reconcileUploadAttempt, {
      runQuery: vi.fn(async () => ({ uploadId: "upl_12345678", providerAttempt: 3, state: "failed", safeFailureCode: "upload_timeout" })),
      runMutation,
    }, { uploadId: "upl_12345678", attempt: 3, restartAttempt: true })).toEqual({ status: "absent", attempt: 3 });
    expect(runMutation).toHaveBeenCalledTimes(1);
  });
});
