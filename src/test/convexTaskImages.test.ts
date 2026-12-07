import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { addTask } from "../../convex/tasks";
import {
  addTaskImages, applyUploadVerification, discardUnclaimedUpload, expireTaskImageUploadAttempt,
  failStaleTaskImageUploads, getDeliveryContext, getTaskImageCollection,
  getTaskImageSummaryForOwner, markUploadFailed, prepareUploadGrant, removeTaskImage,
  reorderTaskImages, restoreTaskImage, stageImageUpload, TASK_IMAGE_UPLOAD_START_TIMEOUT_MS,
  updateTaskImageCaption,
} from "../../convex/taskImages";
import { callHandler, createAuthedCtx, createMemoryDb } from "./convexDbStub";

const stage = (ctx: unknown, uploadId: string, dims = { width: 1200, height: 900, bytes: 500_000, encodingClass: "jpeg" as const }) =>
  callHandler(stageImageUpload, ctx, { uploadId, ...dims });

describe("Convex Task-image contract", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("issues a pre-save upload grant, verifies variants, and serves ready image on claim", async () => {
    const db = createMemoryDb();
    const owner = createAuthedCtx(db, "owner-1");
    await stage(owner, "upload_presave_1");
    const prepared = await callHandler<{ publicId: string }>(prepareUploadGrant, owner, {
      ownerTokenIdentifier: "owner-1", uploadId: "upload_presave_1", requestKey: "grant_presave_1",
      candidatePublicId: "pravah-task-images/opaque-presave-1", issuedAt: 1_786_500_000,
    });
    expect(prepared).toMatchObject({ uploadId: "upload_presave_1", providerAttempt: 1 });

    await expect(callHandler(applyUploadVerification, owner, {
      ownerTokenIdentifier: "owner-1", uploadId: "upload_presave_1", publicId: prepared.publicId, version: 1,
      result: {
        status: "ready",
        master: { format: "jpg", width: 1200, height: 900, bytes: 500_000 },
        card: { format: "webp", width: 640, height: 480, bytes: 80_000 },
        detail: { format: "webp", width: 1200, height: 900, bytes: 180_000 },
      },
    })).resolves.toEqual({ accepted: true, state: "ready" });

    const taskId = await callHandler<Id<"tasks">>(addTask, owner, { title: "Save after ready", imageUploadId: "upload_presave_1" });
    await expect(callHandler(getTaskImageCollection, owner, { taskId })).resolves.toMatchObject({
      active: [{ state: "ready", position: 0 }],
    });
  });

  it("denies delivery on deleted parent Task, redacts secrets, and keeps claim idempotent without primary pointer", async () => {
    const db = createMemoryDb();
    const owner = createAuthedCtx(db, "owner-1");
    vi.spyOn(Date, "now").mockReturnValue(1_785_730_000_000);
    await stage(owner, "upl_stable_1", { width: 1600, height: 1200, bytes: 2_000_000, encodingClass: "jpeg" });

    const taskId = await callHandler<Id<"tasks">>(addTask, owner, {
      title: "Visual context", imageInputs: [{ uploadId: "upl_stable_1", caption: "Safe caption" }],
    });
    expect(owner.scheduler.runAfter).toHaveBeenCalledWith(
      TASK_IMAGE_UPLOAD_START_TIMEOUT_MS,
      expect.anything(),
      expect.objectContaining({ uploadRecordId: db.rows("taskImageUploads")[0]._id, providerAttempt: 0, expectedState: "claimed" }),
    );
    Object.assign(db.rows("taskImageUploads")[0], {
      providerPublicId: "pravah/private/secret-id", deliveryUrl: "https://secret.example/signed", localPath: "file:///private/s.jpg",
    });

    const collection = await callHandler<{ revision: number; active: Array<Record<string, unknown>> }>(getTaskImageCollection, owner, { taskId });
    expect(collection).toMatchObject({ revision: 1, observedAt: 1_785_730_000_000, recoverable: [] });
    expect(collection).not.toHaveProperty("primary");
    expect(collection.active[0]).toMatchObject({ caption: "Safe caption", presentation: { aspectRatio: 4 / 3, variantSet: "task-image-v1" } });
    expect(JSON.stringify(collection)).not.toMatch(/secret-id|secret\.example|file:\/\/|upl_stable_1|provider|url|path/i);

    expect(await callHandler(addTask, owner, { title: "Replay", imageUploadId: "upl_stable_1" })).toBe(taskId);
    expect(db.rows("tasks")).toHaveLength(1);

    Object.assign(db.rows("tasks")[0], { cancelledAt: Date.now() });
    Object.assign(db.rows("taskImages")[0], { state: "ready" });
    Object.assign(db.rows("taskImageUploads")[0], { state: "ready", providerPublicId: "pid", providerVersion: 1, variants: {} });
    await expect(callHandler(getDeliveryContext, owner, { ownerTokenIdentifier: "owner-1", taskImageId: db.rows("taskImages")[0]._id })).resolves.toEqual({ kind: "not_found" });
  });

  it("claims unattached ready upload intact, creates cleanup tombstone on discard, and prevents post-discard claim", async () => {
    const db = createMemoryDb();
    const owner = createAuthedCtx(db, "owner-1");
    await stage(owner, "upl_ready");
    Object.assign(db.rows("taskImageUploads")[0], { state: "ready", providerPublicId: "p/1", providerVersion: 7, variants: { master: { width: 1200, height: 800, bytes: 400_000 } } });
    const readyTask = await callHandler(addTask, owner, { title: "Restored", imageInputs: [{ uploadId: "upl_ready", caption: "Ref" }] });
    expect(db.rows("taskImages")[0]).toMatchObject({ taskId: readyTask, state: "ready", caption: "Ref" });

    await stage(owner, "upl_discard");
    Object.assign(db.rows("taskImageUploads")[1], { state: "ready", providerPublicId: "p/discard", providerVersion: 8 });
    await expect(callHandler(discardUnclaimedUpload, owner, { uploadId: "upl_discard" })).resolves.toEqual({ accepted: true });
    expect(db.rows("taskImageCleanupTombstones")[0]).toMatchObject({ providerPublicId: "p/discard", state: "pending" });

    const racedTask = await callHandler(addTask, owner, { title: "Race", imageInputs: [{ uploadId: "upl_discard" }] });
    expect(db.rows("taskImages").find((r) => r.taskId === racedTask)).toMatchObject({ state: "failed", safeFailureCode: "source_unavailable" });
  });

  it("keeps cross-owner claims fail-safe and returns redacted list summaries", async () => {
    const db = createMemoryDb();
    const owner1 = createAuthedCtx(db, "owner-1");
    const owner2 = createAuthedCtx(db, "owner-2");
    const emptyTaskId = await callHandler<Id<"tasks">>(addTask, owner1, { title: "Empty" });
    await expect(callHandler(getTaskImageCollection, owner1, { taskId: emptyTaskId })).resolves.toMatchObject({ active: [], recoverable: [] });

    await stage(owner1, "upl_owner_1");
    const foreignTaskId = await callHandler<Id<"tasks">>(addTask, owner2, { title: "Other", imageUploadId: "upl_owner_1" });
    await expect(callHandler(getTaskImageCollection, owner2, { taskId: foreignTaskId })).resolves.toMatchObject({
      active: [{ state: "failed", failure: { code: "source_unavailable", retryable: true } }],
    });
    await expect(callHandler(getTaskImageCollection, owner2, { taskId: emptyTaskId })).rejects.toThrow("Task not found");

    await stage(owner1, "upload_summary_1");
    const summaryTask = await callHandler<Id<"tasks">>(addTask, owner1, { title: "Summary", imageUploadId: "upload_summary_1" });
    db.rows("taskImages").at(-1)!.state = "failed";
    const summary = await getTaskImageSummaryForOwner(owner1 as never, "owner-1", summaryTask);
    expect(summary).toEqual({ activeCount: 1, readyCount: 0, failedCount: 1 });
    expect(JSON.stringify(summary)).not.toMatch(/taskImageId|caption|upload|provider|url/i);
  });

  it("manages 5-image collection mutations, caption bounds, stale revisions, and restore/replacement swap", async () => {
    const db = createMemoryDb();
    const owner = createAuthedCtx(db, "owner-1");
    const ids = ["upl_a_1234", "upl_b_1234", "upl_c_1234", "upl_d_1234", "upl_e_1234", "upl_f_1234"];
    for (const id of ids) await stage(owner, id);

    const taskId = await callHandler<Id<"tasks">>(addTask, owner, {
      title: "Gallery", imageInputs: ids.slice(0, 5).map((uploadId, i) => ({ uploadId, ...(i === 0 ? { caption: " Initial caption " } : {}) })),
    });
    const init = await callHandler<{ active: Array<Record<string, unknown>> }>(getTaskImageCollection, owner, { taskId });
    expect(init.active).toHaveLength(5);
    expect(init.active[0].caption).toBe("Initial caption");

    await expect(callHandler(markUploadFailed, owner, { uploadId: ids[0], failureCode: "storage_unavailable" })).resolves.toEqual({ accepted: true, state: "failed" });
    await expect(callHandler(addTaskImages, owner, { taskId, uploadIds: [ids[5]], expectedRevision: 1 })).rejects.toThrow("Task image collection is full");

    await callHandler(reorderTaskImages, owner, { taskId, orderedTaskImageIds: init.active.map((i) => String(i.taskImageId)).reverse(), expectedRevision: 1 });
    await callHandler(updateTaskImageCaption, owner, { taskImageId: init.active[4].taskImageId, caption: "  Primary reference  ", expectedRevision: 2 });
    await callHandler(removeTaskImage, owner, { taskImageId: init.active[4].taskImageId, expectedRevision: 3 });

    await expect(callHandler(restoreTaskImage, owner, { taskImageId: init.active[4].taskImageId, expectedRevision: 1 })).resolves.toMatchObject({ stale: true, revision: 4 });
    await callHandler(restoreTaskImage, owner, { taskImageId: init.active[4].taskImageId, expectedRevision: 4 });
    expect((await callHandler<{ active: Array<{ caption?: string }> }>(getTaskImageCollection, owner, { taskId })).active[0]?.caption).toBe("Primary reference");

    // Remove first image, fill slot 5, then restore removed atomically by swapping out active[4].
    const col5 = await callHandler<{ active: Array<{ taskImageId: string }> }>(getTaskImageCollection, owner, { taskId });
    const swapOutId = col5.active[4].taskImageId as Id<"taskImages">;
    const restoreMeId = col5.active[0].taskImageId as Id<"taskImages">;
    await callHandler(removeTaskImage, owner, { taskImageId: restoreMeId, expectedRevision: 5 });
    await callHandler(addTaskImages, owner, { taskId, uploadIds: [ids[5]], expectedRevision: 6 });
    await callHandler(restoreTaskImage, owner, { taskImageId: restoreMeId, replaceTaskImageId: swapOutId, expectedRevision: 7 });
    const afterSwap = await callHandler<{ active: Array<{ taskImageId: string }>; recoverable: Array<{ taskImageId: string }> }>(getTaskImageCollection, owner, { taskId });
    expect(afterSwap.active).toHaveLength(5);
    expect(afterSwap.active.map((i) => i.taskImageId)).not.toContain(swapOutId);
    expect(afterSwap.recoverable).toEqual([expect.objectContaining({ taskImageId: swapOutId })]);

    await expect(callHandler(updateTaskImageCaption, owner, { taskImageId: restoreMeId, caption: "x".repeat(501), expectedRevision: 8 })).rejects.toThrow("caption_too_long");
  });

  it("blocks master verification resurrection and recovers/expires stuck verifying rows", async () => {
    vi.useFakeTimers();
    const db = createMemoryDb();
    const owner = createAuthedCtx(db, "owner-1");

    await stage(owner, "upl_fail");
    const prep = await callHandler<{ publicId: string }>(prepareUploadGrant, owner, {
      ownerTokenIdentifier: "owner-1", uploadId: "upl_fail", requestKey: "grant_no_resurrect", candidatePublicId: "p/f", issuedAt: 1_786_500_000,
    });
    await callHandler(applyUploadVerification, owner, { ownerTokenIdentifier: "owner-1", uploadId: "upl_fail", publicId: prep.publicId, version: 1, result: { status: "failed", failureCode: "normalization_failed" } });
    await expect(callHandler(applyUploadVerification, owner, {
      ownerTokenIdentifier: "owner-1", uploadId: "upl_fail", publicId: prep.publicId, version: 1,
      result: { status: "verifying", master: { format: "jpg", width: 1200, height: 900, bytes: 500_000 } },
    })).resolves.toEqual({ accepted: false, state: "failed" });

    await stage(owner, "upl_expire");
    const taskId = await callHandler<Id<"tasks">>(addTask, owner, { title: "Stuck", imageUploadId: "upl_expire" });
    const img = db.rows("taskImages").at(-1)!;
    const upl = db.rows("taskImageUploads").at(-1)!;
    const startedAt = Date.now() - 11 * 60 * 1000;
    Object.assign(upl, { state: "verifying", providerPublicId: "p/s", providerVersion: 1, providerAttempt: 1, verificationStartedAt: startedAt, taskImageId: img._id });
    Object.assign(img, { state: "verifying", uploadRecordId: upl._id });

    await expect(callHandler(expireTaskImageUploadAttempt, owner, {
      uploadRecordId: upl._id, providerAttempt: 1, expectedState: "verifying", expectedAt: startedAt,
    })).resolves.toEqual({ expired: true, failureCode: "verification_timeout" });
    await expect(callHandler(getTaskImageCollection, owner, { taskId })).resolves.toMatchObject({
      active: [{ state: "failed", failure: { code: "verification_timeout", retryable: true } }],
    });

    await stage(owner, "upl_legacy");
    const legTask = await callHandler<Id<"tasks">>(addTask, owner, { title: "Legacy", imageUploadId: "upl_legacy" });
    const legImg = db.rows("taskImages").at(-1)!;
    const legUpl = db.rows("taskImageUploads").at(-1)!;
    Object.assign(legUpl, { state: "verifying", providerPublicId: "p/l", providerVersion: 1, providerAttempt: 1, updatedAt: Date.now() - 24 * 60 * 60 * 1000, taskImageId: legImg._id });
    Object.assign(legImg, { state: "verifying", uploadRecordId: legUpl._id });
    await expect(callHandler(failStaleTaskImageUploads, owner, {})).resolves.toEqual({ failed: 1 });
    await expect(callHandler(getTaskImageCollection, owner, { taskId: legTask })).resolves.toMatchObject({
      active: [{ state: "failed", failure: { code: "verification_timeout", retryable: true } }],
    });
  });
});
