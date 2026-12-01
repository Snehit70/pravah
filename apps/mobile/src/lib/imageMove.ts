import AsyncStorage from "@react-native-async-storage/async-storage";
import type { LocalImageExport } from "../store/local/localUploadOverrides";

/**
 * Images from a local workspace, on their way to the cloud.
 *
 * The task upload (syncUpload.ts) moves rows only. Images go after cutover,
 * through the same pipeline as a photo the user adds, because only the
 * signed-in cloud workspace can upload them. At cutover each image is copied
 * out of the image library (the cloud workspace prunes the library to its own
 * images) into a holding folder, and a queue records which cloud task each
 * belongs to. The cloud workspace drains the queue in the background, one
 * image at a time, and deletes each copy once the task has claimed it.
 *
 * The `pravah_` prefix keeps the queue inside the Danger Zone wipe.
 */
export const IMAGE_MOVE_KEY = "pravah_image_move_v1";

/** Runs that fail before a task gives up on its remaining images. */
export const IMAGE_MOVE_MAX_FAILURES = 5;

export type ImageMoveItem = { uri: string; caption?: string };

export type ImageMoveTask = {
  cloudTaskId: string;
  /** In display order. */
  images: ImageMoveItem[];
  failures: number;
};

export type ImageMoveFiles = {
  /** Copies a library image into the holding folder; null when the phone
   *  has no file for it. */
  hold(taskImageId: string): Promise<string | null>;
  remove(uri: string): Promise<void>;
};

export type ImageMoveStore = {
  read(): Promise<string | null>;
  write(value: string | null): Promise<void>;
};

export const asyncStorageImageMoveStore: ImageMoveStore = {
  read: () => AsyncStorage.getItem(IMAGE_MOVE_KEY),
  write: (value) => (value === null ? AsyncStorage.removeItem(IMAGE_MOVE_KEY) : AsyncStorage.setItem(IMAGE_MOVE_KEY, value)),
};

function parse(raw: string | null): ImageMoveTask[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry: Partial<ImageMoveTask>) => {
      if (typeof entry?.cloudTaskId !== "string" || !Array.isArray(entry.images)) return [];
      const images = entry.images.filter((image): image is ImageMoveItem => typeof image?.uri === "string");
      return images.length > 0
        ? [{ cloudTaskId: entry.cloudTaskId, images, failures: typeof entry.failures === "number" ? entry.failures : 0 }]
        : [];
    });
  } catch {
    return [];
  }
}

async function save(store: ImageMoveStore, queue: ImageMoveTask[]) {
  await store.write(queue.length > 0 ? JSON.stringify(queue) : null);
}

export async function loadImageMove(store: ImageMoveStore): Promise<ImageMoveTask[]> {
  return parse(await store.read().catch(() => null));
}

/**
 * At cutover, before the app leaves local mode: holds a copy of every image
 * and records the queue. Images without a file on the phone are skipped.
 * Returns how many images were queued.
 */
export async function stageImageMove(
  images: readonly LocalImageExport[],
  cloudIds: ReadonlyMap<string, string>,
  files: ImageMoveFiles,
  store: ImageMoveStore,
): Promise<number> {
  const byTask = new Map<string, ImageMoveTask>();
  let queued = 0;
  for (const image of images) {
    const cloudTaskId = cloudIds.get(image.taskLocalId);
    if (!cloudTaskId) continue;
    const uri = await files.hold(image.taskImageId).catch(() => null);
    if (!uri) continue;
    const task = byTask.get(cloudTaskId) ?? { cloudTaskId, images: [], failures: 0 };
    task.images.push(image.caption ? { uri, caption: image.caption } : { uri });
    byTask.set(cloudTaskId, task);
    queued += 1;
  }
  // A second cutover attempt replaces the first one's queue.
  await save(store, [...byTask.values()]);
  return queued;
}

/**
 * Adds one held image to its cloud task. "added": the task claimed it.
 * "gone": the task can no longer take it (deleted, or full). Throws when
 * the add may succeed later.
 */
export type AddMovedImage = (cloudTaskId: string, image: ImageMoveItem) => Promise<"added" | "gone">;

let running: Promise<number> | null = null;

/**
 * Drains the queue in one pass, one image at a time, saving after each so a
 * killed app re-adds at most the image it was on. A task whose add fails
 * keeps its remaining images for the next run, and gives them up after
 * `IMAGE_MOVE_MAX_FAILURES` failed runs. Returns how many images were added.
 * One run at a time.
 */
export function runImageMove(addImage: AddMovedImage, files: ImageMoveFiles, store: ImageMoveStore): Promise<number> {
  running ??= drain(addImage, files, store).finally(() => {
    running = null;
  });
  return running;
}

async function drain(addImage: AddMovedImage, files: ImageMoveFiles, store: ImageMoveStore): Promise<number> {
  const queue = await loadImageMove(store);
  const removeAll = (images: readonly ImageMoveItem[]) =>
    Promise.all(images.map((image) => files.remove(image.uri).catch(() => undefined)));
  const kept: ImageMoveTask[] = [];
  let added = 0;
  for (const [index, task] of queue.entries()) {
    const later = queue.slice(index + 1);
    let images = task.images;
    let failed = false;
    while (images.length > 0) {
      const [image, ...remaining] = images as [ImageMoveItem, ...ImageMoveItem[]];
      let outcome: "added" | "gone";
      try {
        outcome = await addImage(task.cloudTaskId, image);
      } catch {
        failed = true;
        break;
      }
      if (outcome === "gone") {
        await removeAll(images);
        images = [];
        break;
      }
      added += 1;
      images = remaining;
      await save(store, [...kept, ...(images.length > 0 ? [{ ...task, images }] : []), ...later]);
      await removeAll([image]);
    }
    if (failed) {
      const failures = task.failures + 1;
      if (failures < IMAGE_MOVE_MAX_FAILURES) kept.push({ ...task, images, failures });
      else await removeAll(images);
    }
    await save(store, [...kept, ...later]);
  }
  return added;
}
