import { describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() },
}));

import {
  IMAGE_MOVE_MAX_FAILURES,
  loadImageMove,
  runImageMove,
  stageImageMove,
  type AddMovedImage,
  type ImageMoveFiles,
  type ImageMoveStore,
} from "../lib/imageMove";

/** A phone's image library and holding folder, and the queue's storage. */
function fakePhone(library: string[]) {
  const held = new Set<string>();
  const files: ImageMoveFiles = {
    async hold(taskImageId) {
      if (!library.includes(taskImageId)) return null;
      const uri = `file:///held/${taskImageId}.jpg`;
      held.add(uri);
      return uri;
    },
    async remove(uri) {
      held.delete(uri);
    },
  };
  let stored: string | null = null;
  const store: ImageMoveStore = {
    read: async () => stored,
    write: async (value) => {
      stored = value;
    },
  };
  return { files, store, held, stored: () => stored };
}

const cloudIds = new Map([
  ["tasks_a", "cloud-a"],
  ["tasks_b", "cloud-b"],
]);

const exported = [
  { taskLocalId: "tasks_a", taskImageId: "taskImages_1", caption: "Front" },
  { taskLocalId: "tasks_a", taskImageId: "taskImages_2" },
  { taskLocalId: "tasks_b", taskImageId: "taskImages_3" },
  // No file on the phone: skipped.
  { taskLocalId: "tasks_b", taskImageId: "taskImages_4" },
  // Its task did not move: skipped.
  { taskLocalId: "tasks_gone", taskImageId: "taskImages_5" },
];

async function stagedPhone() {
  const phone = fakePhone(["taskImages_1", "taskImages_2", "taskImages_3", "taskImages_5"]);
  expect(await stageImageMove(exported, cloudIds, phone.files, phone.store)).toBe(3);
  return phone;
}

describe("image move", () => {
  it("queues held copies per cloud task, in order, with captions", async () => {
    const phone = await stagedPhone();
    expect(await loadImageMove(phone.store)).toEqual([
      {
        cloudTaskId: "cloud-a",
        images: [{ uri: "file:///held/taskImages_1.jpg", caption: "Front" }, { uri: "file:///held/taskImages_2.jpg" }],
        failures: 0,
      },
      { cloudTaskId: "cloud-b", images: [{ uri: "file:///held/taskImages_3.jpg" }], failures: 0 },
    ]);
    expect(phone.held.size).toBe(3);
  });

  it("adds every image, then forgets the queue and the copies", async () => {
    const phone = await stagedPhone();
    const added: Array<[string, string, string | undefined]> = [];
    const addImage: AddMovedImage = async (task, image) => {
      added.push([task, image.uri, image.caption]);
      return "added";
    };
    expect(await runImageMove(addImage, phone.files, phone.store)).toBe(3);
    expect(added).toEqual([
      ["cloud-a", "file:///held/taskImages_1.jpg", "Front"],
      ["cloud-a", "file:///held/taskImages_2.jpg", undefined],
      ["cloud-b", "file:///held/taskImages_3.jpg", undefined],
    ]);
    expect(phone.stored()).toBeNull();
    expect(phone.held.size).toBe(0);
  });

  it("keeps the rest of a task that failed for the next run", async () => {
    const phone = await stagedPhone();
    let calls = 0;
    const flaky: AddMovedImage = async (task) => {
      calls += 1;
      if (task === "cloud-a" && calls === 2) throw new Error("offline");
      return "added";
    };
    expect(await runImageMove(flaky, phone.files, phone.store)).toBe(2);
    expect(await loadImageMove(phone.store)).toEqual([
      { cloudTaskId: "cloud-a", images: [{ uri: "file:///held/taskImages_2.jpg" }], failures: 1 },
    ]);
    expect([...phone.held]).toEqual(["file:///held/taskImages_2.jpg"]);

    expect(await runImageMove(async () => "added", phone.files, phone.store)).toBe(1);
    expect(phone.stored()).toBeNull();
  });

  it("drops a task that is gone or keeps failing", async () => {
    const phone = await stagedPhone();
    const addImage: AddMovedImage = async (task) => {
      if (task === "cloud-a") return "gone";
      throw new Error("server error");
    };
    for (let run = 1; run <= IMAGE_MOVE_MAX_FAILURES; run += 1) {
      expect(await runImageMove(addImage, phone.files, phone.store)).toBe(0);
    }
    expect(phone.stored()).toBeNull();
    expect(phone.held.size).toBe(0);
  });

  it("runs once at a time", async () => {
    const phone = await stagedPhone();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    let calls = 0;
    const slow: AddMovedImage = async () => {
      calls += 1;
      await gate;
      return "added";
    };
    const first = runImageMove(slow, phone.files, phone.store);
    const second = runImageMove(slow, phone.files, phone.store);
    expect(second).toBe(first);
    release();
    expect(await first).toBe(3);
    expect(calls).toBe(3);
  });

  it("reads a damaged queue as empty", async () => {
    const phone = fakePhone([]);
    await phone.store.write("{oops");
    expect(await loadImageMove(phone.store)).toEqual([]);
  });
});
