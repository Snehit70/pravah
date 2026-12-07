import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTaskImageCoordinator,
  TASK_IMAGE_VERIFICATION_REQUEST_TIMEOUT_MS,
  UPLOAD_RETRY_DELAYS_MS,
  type TaskImageCoordinatorDependencies,
  type TaskImageSourceKind,
} from "../lib/taskImageCoordinator";

type UploadResult = Awaited<ReturnType<TaskImageCoordinatorDependencies["upload"]>>;

const PROVIDER_RESULT: UploadResult = {
  publicId: "provider-private-id",
  version: 1,
  signature: "provider-response-signature",
  resourceType: "image",
  deliveryType: "authenticated",
  format: "jpg",
  width: 1600,
  height: 1200,
  bytes: 2_000_000,
  eager: [],
};

const GRANT = {
  uploadUrl: "https://api.cloudinary.example/private",
  signature: "signed-secret-capability",
  apiKey: "public-key",
  signedParameters: { timestamp: "1" },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

function makeSourceStore(key = "upl_mobile_1.jpg", uri = "file:///private/durable.jpg") {
  return {
    persist: vi.fn(async () => ({ sourceKey: key, uri })),
    resolve: vi.fn(async () => uri),
    remove: vi.fn(async () => undefined),
  };
}

function makeManifestStore(uploads: Record<string, unknown>[] = [], visibleUploadIds?: string[]) {
  let persisted: unknown = { version: 2, ...(visibleUploadIds ? { visibleUploadIds } : {}), uploads };
  return {
    load: vi.fn(async () => persisted),
    save: vi.fn(async (_scope: string, next: unknown) => { persisted = next; }),
    peek: () => persisted,
  };
}

function createDependencies(): TaskImageCoordinatorDependencies {
  return {
    createUploadId: vi.fn(() => "upl_mobile_1"),
    acquireSource: vi.fn(async (kind: TaskImageSourceKind) => ({
      kind, uri: `content://private/${kind}`, previewUri: `file:///private/preview-${kind}.jpg`,
    })),
    normalize: vi.fn(async (source) => ({
      uri: "file:///private/normalized.jpg",
      previewUri: source.previewUri,
      encodingClass: "jpeg" as const,
      width: 1600,
      height: 1200,
      bytes: 2_000_000,
    })),
    stage: vi.fn(async () => undefined),
    issueGrant: vi.fn(async () => GRANT),
    upload: vi.fn(async () => ({ ...PROVIDER_RESULT, secureUrl: "https://secret.example/master" })),
    verify: vi.fn(async () => ({ state: "verifying" as const })),
  };
}

function sequentialIds(deps: TaskImageCoordinatorDependencies, prefix = "upl_mobile_") {
  let n = 0;
  deps.createUploadId = vi.fn(() => `${prefix}${++n}`);
}

describe("keyboard image insertion", () => {
  it("hydrates concurrent preview calls once, skips draft state, and clears when paused", async () => {
    const loaded = deferred<unknown>();
    const manifestStore = { load: vi.fn(() => loaded.promise), save: vi.fn(async () => undefined) };
    const sourceStore = makeSourceStore("upl_mobile_1.png", "file:///durable.png");
    const coordinator = createTaskImageCoordinator({ ...createDependencies(), manifestStore, sourceStore, ownerScope: () => "owner-a" });

    const [a, b] = [coordinator.resolveLocalTaskImage("image_1"), coordinator.resolveLocalTaskImage("image_1")];
    loaded.resolve({
      version: 2,
      visibleUploadIds: [],
      uploads: [{ uploadId: "upl_mobile_1", taskId: "task_1", taskImageId: "image_1", state: "uploading", sourceKey: "upl_mobile_1.png", attempt: 1, retryCount: 0, needsReconciliation: false, paused: false }],
    });
    await expect(Promise.all([a, b])).resolves.toEqual(["file:///durable.png", "file:///durable.png"]);
    expect(manifestStore.load).toHaveBeenCalledTimes(1);
    expect(coordinator.getViewStates()).toEqual([]);
    expect(coordinator.getTaskImageViewStates("task_1")).toMatchObject([{ taskImageId: "image_1", state: "pending" }]);

    expect(coordinator.pauseTaskImageUpload("task_1", "image_1")).toBe(true);
    await expect(coordinator.resolveLocalTaskImage("image_1")).resolves.toBeNull();
  });

  it("isolates overlapping keyboard selections and cleans up discards during persist or stage", async () => {
    const deps = createDependencies();
    sequentialIds(deps, "upload-");
    const firstNorm = deferred<Awaited<ReturnType<typeof deps.normalize>>>();
    const baseNormalize = deps.normalize;
    deps.normalize = vi.fn((s) => (s.uri === "file:///first.png" ? firstNorm.promise : baseNormalize(s)));
    const coordinator = createTaskImageCoordinator(deps);

    const p1 = coordinator.select("paste", 5, { kind: "paste", uri: "file:///first.png", previewUri: "file:///first.png" });
    await vi.waitFor(() => expect(deps.normalize).toHaveBeenCalledTimes(1));
    const p2 = await coordinator.select("paste", 5, { kind: "paste", uri: "file:///second.png", previewUri: "file:///second.png" });
    coordinator.clearAfterSaveAndStay(p2);
    expect(coordinator.getViewStates().map((i) => i.uploadId)).toEqual(["upload-1"]);

    firstNorm.resolve(await baseNormalize({ kind: "paste", uri: "file:///first.png", previewUri: "file:///first.png" }));
    expect(await p1).toEqual(["upload-1"]);
    expect(deps.acquireSource).not.toHaveBeenCalled();

    const persistDeps = createDependencies();
    const persisted = deferred<{ sourceKey: string; uri: string }>();
    const sourceStore = { persist: vi.fn(() => persisted.promise), resolve: vi.fn(async () => null), remove: vi.fn(async () => undefined) };
    const discardUnclaimedUpload = vi.fn(async () => undefined);
    const stageDeps = createDependencies();
    const staged = deferred<void>();
    stageDeps.stage = vi.fn(() => staged.promise);
    const stageStore = makeSourceStore("discarded-stage", "file:///d.png");

    const cPersist = createTaskImageCoordinator({ ...persistDeps, sourceStore });
    const sel1 = cPersist.select("paste", 5, { kind: "paste", uri: "file:///k1.png", previewUri: "file:///k1.png" });
    await vi.waitFor(() => expect(sourceStore.persist).toHaveBeenCalled());
    cPersist.discard();
    persisted.resolve({ sourceKey: "discarded-persist", uri: "file:///d.png" });
    await sel1;
    expect(persistDeps.stage).not.toHaveBeenCalled();
    expect(sourceStore.remove).toHaveBeenCalledWith("discarded-persist");

    const cStage = createTaskImageCoordinator({ ...stageDeps, sourceStore: stageStore, discardUnclaimedUpload });
    const sel2 = cStage.select("paste", 5, { kind: "paste", uri: "file:///k2.png", previewUri: "file:///k2.png" });
    await vi.waitFor(() => expect(stageDeps.stage).toHaveBeenCalled());
    cStage.discard();
    staged.resolve();
    await sel2;
    await vi.waitFor(() => expect(stageStore.remove).toHaveBeenCalledWith("discarded-stage"));
    expect(discardUnclaimedUpload).toHaveBeenCalledTimes(2);
  });
});

describe("Task-image mobile coordinator", () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each(["photos", "camera", "paste"] as const)("routes %s through normalization and owner staging", async (kind) => {
    const deps = createDependencies();
    const coordinator = createTaskImageCoordinator(deps);
    await coordinator.select(kind);
    expect(deps.acquireSource).toHaveBeenCalledWith(kind);
    expect(deps.stage).toHaveBeenCalledWith({ uploadId: "upl_mobile_1", encodingClass: "jpeg", width: 1600, height: 1200, bytes: 2_000_000 });
    expect(coordinator.getViewState()).toMatchObject({ uploadId: "upl_mobile_1", state: "pending", previewUri: `file:///private/preview-${kind}.jpg` });
  });

  it("caps multi-photo picker to remaining slots and keeps valid items when one fails", async () => {
    const deps = createDependencies();
    sequentialIds(deps);
    deps.acquireSources = vi.fn(async (_k, limit) =>
      Array.from({ length: limit + 1 }, (_, i) => ({ kind: "photos" as const, uri: `content://p/${i}`, previewUri: `file:///p/${i}.jpg` })),
    );
    const coordinator = createTaskImageCoordinator(deps);
    await coordinator.select("camera");
    await coordinator.select("camera");
    await coordinator.select("photos");
    expect(deps.acquireSources).toHaveBeenCalledWith("photos", 3);
    expect(coordinator.getViewStates()).toHaveLength(5);

    const errDeps = createDependencies();
    sequentialIds(errDeps);
    errDeps.acquireSources = vi.fn(async () => [
      { kind: "photos" as const, uri: "content://good-1", previewUri: "file:///good-1.jpg" },
      { kind: "photos" as const, uri: "content://bad", previewUri: "file:///bad.jpg" },
      { kind: "photos" as const, uri: "content://good-2", previewUri: "file:///good-2.jpg" },
    ]);
    errDeps.normalize = vi.fn(async (s) => {
      if (s.uri.endsWith("/bad")) throw Object.assign(new Error("bad"), { code: "unsupported_format" });
      return { uri: `${s.uri}/n.jpg`, previewUri: s.previewUri, encodingClass: "jpeg" as const, width: 100, height: 100, bytes: 100 };
    });
    const c2 = createTaskImageCoordinator(errDeps);
    await c2.select("photos");
    expect(c2.getViewStates().map((i) => i.state)).toEqual(["pending", "failed", "pending"]);
    expect(errDeps.stage).toHaveBeenCalledTimes(2);
  });

  it("keeps Task save decoupled from detached upload failure, strips secureUrl on verify, and avoids writing manifests per progress tick", async () => {
    const deps = createDependencies();
    const store = makeManifestStore();
    const uploadDef = deferred<UploadResult>();
    let report!: (n: number) => void;
    deps.upload = vi.fn(async (_u, _g, opts) => { report = opts!.onProgress; return uploadDef.promise; });
    const coordinator = createTaskImageCoordinator({ ...deps, ownerScope: () => "owner", manifestStore: store });
    await coordinator.select("photos");
    const completion = coordinator.beginUploadAfterSave();
    coordinator.clearAfterSaveAndStay();
    expect(coordinator.getViewState()).toBeNull();
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 0));
    const checkpoints = store.save.mock.calls.length;
    for (let i = 1; i <= 25; i += 1) report(i / 25);
    await new Promise((r) => setTimeout(r, 0));
    expect(store.save).toHaveBeenCalledTimes(checkpoints);
    uploadDef.resolve(PROVIDER_RESULT);
    await completion;
    expect(deps.verify).toHaveBeenCalledWith(expect.not.objectContaining({ secureUrl: expect.anything() }));
    coordinator.dispose();

    const failDeps = createDependencies();
    failDeps.issueGrant = vi.fn(async () => { throw Object.assign(new Error("down"), { code: "storage_unavailable" }); });
    failDeps.reportFailure = vi.fn(async () => undefined);
    const c2 = createTaskImageCoordinator(failDeps);
    await c2.select("photos");
    await c2.beginUploadAfterSave();
    expect(failDeps.reportFailure).toHaveBeenCalledWith({ uploadId: "upl_mobile_1", failureCode: "storage_unavailable", attempt: 0 });
  });

  it("surfaces redacted non-retryable failures and clipboard reference error without placeholder", async () => {
    const deps = createDependencies();
    deps.normalize = vi.fn(async () => {
      throw Object.assign(new Error("decoder secret"), { code: "animated_image", retryable: false });
    });
    const coordinator = createTaskImageCoordinator(deps);
    await coordinator.select("paste");
    expect(coordinator.getViewState()).toMatchObject({ state: "failed", failure: { code: "animated_image", retryable: false } });
    expect(JSON.stringify(coordinator.serialize())).not.toMatch(/content:\/\/|file:\/\/|cloudinary|signed-secret|provider-private|decoder secret/);

    deps.acquireSource = vi.fn(async () => { throw Object.assign(new Error("ref"), { code: "clipboard_reference_only", retryable: false }); });
    const c2 = createTaskImageCoordinator(deps);
    await c2.select("paste");
    expect(c2.getViewStates()).toEqual([]);
    expect(c2.getLastError()).toContain("Clipboard contains a file reference");
  });

  it("enforces 5-image limit, caption trimming, reordering, slot replacement, and background isolation", async () => {
    const deps = createDependencies();
    sequentialIds(deps);
    const coordinator = createTaskImageCoordinator(deps);
    for (let i = 0; i < 6; i += 1) await coordinator.select("photos");
    expect(coordinator.getViewStates()).toHaveLength(5);
    expect(coordinator.getLastError()).toBe("Task image limit reached");

    const ids = coordinator.getViewStates().map((i) => i.uploadId);
    coordinator.updateCaption(ids[0], "  First reference  ");
    coordinator.reorder([ids[1], ids[0], ...ids.slice(2)]);
    expect(coordinator.getImageInputsForSave()).toContainEqual({ uploadId: ids[0], caption: "First reference" });
    coordinator.remove(ids[0]);
    await coordinator.select("paste");
    expect(coordinator.getViewStates()).toHaveLength(5);

    const bgDeps = createDependencies();
    sequentialIds(bgDeps, "bg-");
    const cBg = createTaskImageCoordinator(bgDeps);
    await cBg.select("photos", 1);
    const bgId = await cBg.prepareBackground({ kind: "photos", uri: "file:///m.jpg", previewUri: "file:///m.jpg" });
    cBg.discard();
    void cBg.beginUploadAfterSave();
    expect(bgDeps.issueGrant).not.toHaveBeenCalled();
    cBg.associateUploadsWithTask("task_1", [bgId]);
    await cBg.beginUploadAfterSave([bgId]);
    expect(bgDeps.issueGrant).toHaveBeenCalledTimes(1);

    bgDeps.stage = vi.fn(async () => { throw new Error("stage failed"); });
    await expect(cBg.prepareBackground({ kind: "photos", uri: "file:///m.jpg", previewUri: "file:///m.jpg" })).rejects.toThrow("stage failed");
  });

  it("persists redacted manifest, restores order, prunes sealed records, and saves library before source removal", async () => {
    const deps = createDependencies();
    sequentialIds(deps);
    const store = makeManifestStore();
    const sourceStore = makeSourceStore();
    const libraryStore = { save: vi.fn(async () => undefined) };
    deps.verify = vi.fn(async () => ({ state: "ready" as const }));

    const coordinator = createTaskImageCoordinator({ ...deps, ownerScope: () => "owner-a", manifestStore: store, sourceStore, libraryStore });
    await coordinator.select("photos");
    await coordinator.select("camera");
    const ids = coordinator.getViewStates().map((i) => i.uploadId);
    coordinator.reorder([ids[1], ids[0]]);
    await new Promise((r) => setTimeout(r, 0));
    expect(JSON.stringify(store.peek())).not.toMatch(/content:\/\/|file:\/\/|https:\/\/|signature|grant|secret|publicId|secureUrl/);

    const restored = createTaskImageCoordinator({ ...createDependencies(), ownerScope: () => "owner-a", manifestStore: store });
    await restored.hydrate();
    expect(restored.getViewStates().map((i) => i.uploadId)).toEqual([ids[1], ids[0]]);

    coordinator.associateUploadsWithTask("task_1", [ids[0]]);
    coordinator.associateTaskImageOrder("task_1", ["image_1"]);
    await coordinator.beginUploadAfterSave([ids[0]]);
    expect(libraryStore.save).toHaveBeenCalledWith("image_1", "file:///private/durable.jpg");
    expect(libraryStore.save.mock.invocationCallOrder[0]).toBeLessThan(sourceStore.remove.mock.invocationCallOrder[0]);

    const discardUnclaimedUpload = vi.fn(async () => undefined);
    const sealed = createTaskImageCoordinator({
      ...createDependencies(),
      ownerScope: () => "owner-a",
      reconcileAttempt: vi.fn(async () => ({ status: "unknown" as const })),
      discardUnclaimedUpload,
      manifestStore: makeManifestStore([{ uploadId: "u1", taskId: "t1", state: "ready", attempt: 1, retryCount: 0, needsReconciliation: false, paused: false }]),
    });
    await sealed.reconcileOnForeground();
    expect(sealed.serialize().uploads).toHaveLength(0);
  });

  it("runs at most two uploads concurrently, tracks indeterminate verification, and cancels stalled uploads", async () => {
    const deps = createDependencies();
    sequentialIds(deps);
    const queue: Array<ReturnType<typeof deferred<UploadResult>>> = [];
    deps.upload = vi.fn(() => { const d = deferred<UploadResult>(); queue.push(d); return d.promise; });
    deps.verify = vi.fn(async () => ({ state: "verifying" as const }));
    const coordinator = createTaskImageCoordinator(deps);
    for (let i = 0; i < 4; i += 1) await coordinator.select("photos");
    const done = coordinator.beginUploadAfterSave();
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledTimes(2));
    expect(coordinator.getViewStates().filter((i) => i.state === "uploading")).toHaveLength(2);
    queue[0].resolve(PROVIDER_RESULT);
    queue[1].resolve(PROVIDER_RESULT);
    await vi.waitFor(() => expect(deps.upload).toHaveBeenCalledTimes(4));
    queue[2].resolve(PROVIDER_RESULT);
    queue[3].resolve(PROVIDER_RESULT);
    await done;
    expect(coordinator.getViewStates().every((i) => i.state === "verifying" && i.progress === undefined)).toBe(true);

    vi.useFakeTimers();
    const stallDeps = createDependencies();
    const stalled = deferred<UploadResult>();
    stallDeps.upload = vi.fn(() => stalled.promise);
    stallDeps.abortUpload = vi.fn(() => stalled.resolve(PROVIDER_RESULT));
    const cStall = createTaskImageCoordinator(stallDeps);
    await cStall.select("photos");
    const cDone = cStall.beginUploadAfterSave();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(stallDeps.abortUpload).toHaveBeenCalledWith({ uploadId: "upl_mobile_1" });
    expect(cStall.getViewState()).toMatchObject({ state: "failed", failure: { code: "upload_timeout", retryable: true } });
    await cDone;
  });

  it("keeps timed-out verification in preparation until reconciliation reports failure", async () => {
    vi.useFakeTimers();
    const deps = createDependencies();
    deps.verify = vi.fn(() => new Promise<Awaited<ReturnType<TaskImageCoordinatorDependencies["verify"]>>>(() => undefined));
    const coordinator = createTaskImageCoordinator(deps);
    await coordinator.select("photos");
    const done = coordinator.beginUploadAfterSave();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TASK_IMAGE_VERIFICATION_REQUEST_TIMEOUT_MS);
    await done;
    expect(coordinator.getViewState()).toMatchObject({ state: "verifying", failure: undefined });

    deps.reconcileAttempt = vi.fn(async () => ({ status: "failed" as const, attempt: 1, failure: { code: "verification_timeout" as const, retryable: true } }));
    await coordinator.reconcileOnForeground();
    expect(coordinator.getViewState()).toMatchObject({ state: "failed", failure: { code: "verification_timeout", retryable: true } });
    expect(deps.upload).toHaveBeenCalledTimes(1);
  });

  it("applies 5s/30s/2m backoff before manual retry, preserves attempt until grant succeeds, and keeps usage/transport failures retryable", async () => {
    vi.useFakeTimers();
    const deps = createDependencies();
    deps.upload = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("1"), { code: "network_error", retryable: true }))
      .mockRejectedValueOnce(Object.assign(new Error("2"), { code: "network_error", retryable: true }))
      .mockRejectedValueOnce(Object.assign(new Error("3"), { code: "network_error", retryable: true }))
      .mockRejectedValueOnce(Object.assign(new Error("4"), { code: "network_error", retryable: true }))
      .mockResolvedValueOnce(PROVIDER_RESULT);
    deps.verify = vi.fn(async () => ({ state: "ready" as const }));
    const coordinator = createTaskImageCoordinator(deps);
    await coordinator.select("photos");
    await coordinator.beginUploadAfterSave();
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deps.upload).toHaveBeenCalledTimes(4);
    expect(coordinator.getViewState()).toMatchObject({ state: "failed", retryAt: undefined });
    await coordinator.retry("upl_mobile_1");
    expect(deps.upload).toHaveBeenCalledTimes(5);
    vi.useRealTimers();

    const grantDeps = createDependencies();
    grantDeps.issueGrant = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("ConvexError"), { data: { code: "usage_blocked", retryable: true } }))
      .mockResolvedValueOnce({ ...GRANT, attempt: 1 });
    grantDeps.verify = vi.fn(async () => ({ state: "ready" as const }));
    const cg = createTaskImageCoordinator(grantDeps);
    await cg.select("photos");
    await cg.beginUploadAfterSave();
    expect(cg.serialize().uploads[0].attempt).toBe(0);
    await cg.retry("upl_mobile_1");
    expect(grantDeps.issueGrant).toHaveBeenNthCalledWith(2, { uploadId: "upl_mobile_1", requestKey: "grant_upl_mobile_1_attempt_1" });
    expect(cg.serialize().uploads[0].attempt).toBe(1);
  });

  it("reconciles ambiguous, present, unknown, and interrupted uploads without duplicating work", async () => {
    const deps = createDependencies();
    deps.reconcileAttempt = vi.fn(async () => ({ status: "absent" as const, attempt: 1 }));
    const c1 = createTaskImageCoordinator(deps);
    await c1.select("paste");
    c1.associateUploadsWithTask("task_1", ["upl_mobile_1"]);
    c1.associateTaskImageOrder("task_1", ["image_1"]);
    await c1.retryTaskImageUpload("task_1", "image_1", undefined, { code: "verification_timeout", retryable: true }, 1);
    expect(deps.issueGrant).toHaveBeenCalledWith({ uploadId: "upl_mobile_1", requestKey: "grant_upl_mobile_1_attempt_2" });

    const activeDeps = createDependencies();
    activeDeps.reconcileAttempt = vi.fn(async () => ({ status: "uploading" as const, attempt: 1 }));
    const c2 = createTaskImageCoordinator({
      ...activeDeps,
      ownerScope: () => "owner-a",
      manifestStore: makeManifestStore([{
        uploadId: "upl_mobile_1", taskId: "task_1", taskImageId: "image_1", state: "failed",
        sourceKey: "upl_mobile_1.jpg", attempt: 1, retryCount: 0, needsReconciliation: true, restartAttempt: true, paused: false,
        failure: { code: "network_error", retryable: true },
      }]),
    });
    await c2.hydrate();
    await c2.retry("upl_mobile_1");
    expect(activeDeps.issueGrant).not.toHaveBeenCalled();
    expect(c2.getTaskImageViewStates("task_1")).toMatchObject([{ state: "uploading" }]);

    vi.useFakeTimers();
    const unkDeps = createDependencies();
    unkDeps.upload = vi.fn().mockRejectedValueOnce(Object.assign(new Error("timeout"), { code: "network_error", retryable: true }));
    unkDeps.reconcileAttempt = vi.fn(async () => ({ status: "unknown" as const }));
    const c3 = createTaskImageCoordinator(unkDeps);
    await c3.select("photos");
    await c3.beginUploadAfterSave();
    await vi.advanceTimersByTimeAsync(UPLOAD_RETRY_DELAYS_MS[0]);
    expect(unkDeps.issueGrant).toHaveBeenCalledTimes(1);
    expect(c3.getViewState()).toMatchObject({ state: "failed", failure: { code: "provider_unavailable", retryable: true } });
  });

  it("gates manifest hydration on authenticated owner and sanitizes malformed persisted entries", async () => {
    const owner = { id: undefined as string | undefined };
    const saved: unknown[] = [];
    const store = {
      load: vi.fn(async () => ({
        version: 2,
        uploads: [{
          uploadId: "upl_mobile_1", state: "failed", sourceKey: "file:///private/source.jpg",
          failure: { code: "network_error", retryable: true, rawResponse: "provider-secret" },
          attempt: 0, retryCount: 0, needsReconciliation: false, paused: false,
        }],
      })),
      save: vi.fn(async (_s: string, m: unknown) => { saved.push(m); }),
    };
    const coordinator = createTaskImageCoordinator({ ...createDependencies(), ownerScope: () => owner.id, manifestStore: store });
    await coordinator.hydrate();
    expect(coordinator.isHydrated()).toBe(false);
    expect(store.load).not.toHaveBeenCalled();

    owner.id = "owner-a";
    await coordinator.hydrate();
    expect(coordinator.isHydrated()).toBe(true);
    expect(JSON.stringify(saved.at(-1))).not.toMatch(/file:\/\/|rawResponse|provider-secret/);
  });

  it("handles recoverable pause/resume, recovery deadline expiry, permanent delete, and in-flight pause barrier", async () => {
    let now = 1_000;
    const deps = createDependencies();
    deps.now = () => now;
    const sourceStore = makeSourceStore();
    deps.verify = vi.fn(async () => ({ state: "ready" as const }));
    const c1 = createTaskImageCoordinator({ ...deps, sourceStore });
    await c1.select("photos");
    c1.associateUploadsWithTask("task_1", ["upl_mobile_1"]);
    expect(c1.pauseTaskUploads("task_1")).toBe(1);
    now += 30 * 60 * 1000;
    await c1.reconcileOnForeground();
    expect(c1.serialize().uploads).toHaveLength(0);
    expect(sourceStore.remove).toHaveBeenCalledWith("upl_mobile_1.jpg");

    const barrierDeps = createDependencies();
    const inFlight = deferred<UploadResult>();
    barrierDeps.upload = vi.fn().mockImplementationOnce(async () => inFlight.promise).mockResolvedValue(PROVIDER_RESULT);
    barrierDeps.verify = vi.fn(async () => ({ state: "ready" as const }));
    const c2 = createTaskImageCoordinator(barrierDeps);
    await c2.select("photos");
    c2.associateUploadsWithTask("task_1", ["upl_mobile_1"]);
    const comp = c2.beginUploadAfterSave();
    await vi.waitFor(() => expect(barrierDeps.upload).toHaveBeenCalledTimes(1));
    c2.pauseTaskUploads("task_1");
    inFlight.resolve(PROVIDER_RESULT);
    await comp;
    expect(c2.getViewState()).toMatchObject({ state: "pending" });
    await c2.resumeTaskUploads("task_1");
    await c2.beginUploadAfterSave();
    expect(c2.serialize().uploads).toHaveLength(0);
  });
});
