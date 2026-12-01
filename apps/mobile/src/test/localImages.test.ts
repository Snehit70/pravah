import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-sqlite", () => ({ openDatabaseAsync: vi.fn() }));

import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { LocalDoc } from "../store/local/localDatabase";
import { LOCAL_UPLOAD_URL, uploadLocally } from "../store/local/localImageOverrides";
import { openLocalStore, type OpenedLocalStore } from "../store/local/openLocalStore";
import type { LocalPersistence } from "../store/local/sqlitePersistence";

function memoryDisk(): () => Promise<LocalPersistence> {
  const docs = new Map<string, { table: string; doc: LocalDoc }>();
  return async () => ({
    deviceId: "phone",
    initialDocs: [...docs.values()].map((entry) => structuredClone(entry)),
    write(changes) {
      for (const change of changes) {
        if (change.doc) docs.set(change.id, { table: change.table, doc: structuredClone(change.doc) });
        else docs.delete(change.id);
      }
    },
    close: async () => undefined,
  });
}

const opened: OpenedLocalStore[] = [];
afterEach(async () => {
  for (const result of opened.splice(0)) await result.close();
});

async function taskWithStagedImage() {
  const result = await openLocalStore({ openPersistence: memoryDisk() });
  opened.push(result);
  const { runtime } = result;
  const taskId = (await runtime.mutation(api.tasks.addTask, { title: "With a photo" })) as Id<"tasks">;
  const uploadId = "upl_local_0001";
  await runtime.mutation(api.taskImages.stageImageUpload, {
    uploadId,
    encodingClass: "jpeg",
    width: 1200,
    height: 800,
    bytes: 240_000,
  });
  await runtime.mutation(api.taskImages.addTaskImages, { taskId, uploadIds: [uploadId], expectedRevision: 0 });
  return { runtime, taskId, uploadId };
}

describe("local task images", () => {
  it("goes from staged to ready without leaving the device", async () => {
    const { runtime, taskId, uploadId } = await taskWithStagedImage();

    const grant = await runtime.action(api.taskImageActions.issueUploadGrant, {
      uploadId,
      requestKey: "req_local_0001",
    });
    expect(grant.uploadUrl).toBe(LOCAL_UPLOAD_URL);

    const result = await uploadLocally("file:///staged.jpg", grant);
    const verified = await runtime.action(api.taskImageActions.submitUploadResult, { uploadId, ...result });
    expect(verified).toEqual({ state: "ready" });

    const collection = await runtime.query(api.taskImages.getTaskImageCollection, { taskId });
    expect(collection.active).toHaveLength(1);
    expect(collection.active[0]?.state).toBe("ready");

    // The phone holds the only copy, so there is never a URL to fetch.
    const [image] = collection.active;
    if (!image) throw new Error("image missing");
    expect(
      await runtime.action(api.taskImageActions.resolveTaskImage, { taskImageId: image.taskImageId, variant: "card" }),
    ).toEqual({ kind: "not_found" });
    expect(
      await runtime.action(api.taskImageActions.reconcileUploadAttempt, { uploadId, attempt: grant.attempt }),
    ).toEqual({ status: "ready" });
  });

  it("restarts an attempt the app was killed during", async () => {
    const { runtime, taskId, uploadId } = await taskWithStagedImage();
    const grant = await runtime.action(api.taskImageActions.issueUploadGrant, {
      uploadId,
      requestKey: "req_local_0002",
    });

    const reconciled = await runtime.action(api.taskImageActions.reconcileUploadAttempt, {
      uploadId,
      attempt: grant.attempt,
    });
    expect(reconciled).toEqual({ status: "absent", attempt: grant.attempt });
    const collection = await runtime.query(api.taskImages.getTaskImageCollection, { taskId });
    expect(collection.active[0]?.state).toBe("pending");

    // The next attempt completes normally.
    const retry = await runtime.action(api.taskImageActions.issueUploadGrant, {
      uploadId,
      requestKey: "req_local_0003",
    });
    const result = await uploadLocally("file:///staged.jpg", retry);
    expect(await runtime.action(api.taskImageActions.submitUploadResult, { uploadId, ...result })).toEqual({
      state: "ready",
    });
  });

  it("refuses a result for another attempt", async () => {
    const { runtime, uploadId } = await taskWithStagedImage();
    await runtime.action(api.taskImageActions.issueUploadGrant, { uploadId, requestKey: "req_local_0004" });
    const result = await uploadLocally("file:///staged.jpg", {
      uploadUrl: LOCAL_UPLOAD_URL,
      signedParameters: { public_id: "local-someone-else" },
    });
    expect(await runtime.action(api.taskImageActions.submitUploadResult, { uploadId, ...result })).toMatchObject({
      state: "failed",
    });
  });

  it("refuses a grant that came from the cloud", async () => {
    await expect(
      uploadLocally("file:///staged.jpg", { uploadUrl: "https://api.cloudinary.example", signedParameters: {} }),
    ).rejects.toThrow("upload_failed");
  });
});
