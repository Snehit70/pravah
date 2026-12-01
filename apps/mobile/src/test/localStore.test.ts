/** @vitest-environment happy-dom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { makeFunctionReference } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-sqlite", () => ({ openDatabaseAsync: vi.fn() }));

import { api } from "../../../../convex/_generated/api";
import type { DocChange, LocalDoc } from "../store/local/localDatabase";
import { encodeArgs, LocalQueryCache } from "../store/local/localQueryCache";
import { CloudOnlyError } from "../store/local/localRuntime";
import { openLocalStore, type OpenedLocalStore } from "../store/local/openLocalStore";
import type { LocalPersistence } from "../store/local/sqlitePersistence";
import type { PravahStore, StoreClient } from "../store";

/** A fake SQLite file: survives reopening, records every commit. */
function memoryDisk(deviceId = "device1") {
  const docs = new Map<string, { table: string; doc: LocalDoc }>();
  const commits: DocChange[][] = [];
  let failNextWrite = false;
  return {
    docs,
    commits,
    failNextWrite() {
      failNextWrite = true;
    },
    open: async (): Promise<LocalPersistence> => ({
      deviceId,
      initialDocs: [...docs.values()].map((entry) => structuredClone(entry)),
      write(changes) {
        if (failNextWrite) {
          failNextWrite = false;
          throw new Error("disk full");
        }
        commits.push([...changes]);
        for (const change of changes) {
          if (change.doc) docs.set(change.id, { table: change.table, doc: structuredClone(change.doc) });
          else docs.delete(change.id);
        }
      },
      close: async () => undefined,
    }),
  };
}

const opened: OpenedLocalStore[] = [];
async function open(disk: ReturnType<typeof memoryDisk>, cloudFallback?: PravahStore) {
  const result = await openLocalStore({ openPersistence: disk.open, cloudFallback });
  opened.push(result);
  return result;
}

afterEach(async () => {
  vi.useRealTimers();
  for (const result of opened.splice(0)) await result.close();
});

describe("openLocalStore", () => {
  it("owns new documents as the device and keeps them across reopening", async () => {
    const disk = memoryDisk("phone-a");
    const first = await open(disk);
    await first.runtime.mutation(api.tasks.addTask, { title: "Persisted" });
    await first.close();

    const [stored] = [...disk.docs.values()].filter((entry) => entry.table === "tasks");
    expect(stored?.doc.ownerTokenIdentifier).toBe("local|phone-a");

    const second = await open(disk);
    const tasks = await second.runtime.query(api.tasks.listTasks, {});
    expect(tasks.map((task) => task.title)).toEqual(["Persisted"]);
  });

  it("fails the mutation and changes nothing when the disk write fails", async () => {
    const disk = memoryDisk();
    const { runtime } = await open(disk);
    disk.failNextWrite();
    await expect(runtime.mutation(api.tasks.addTask, { title: "Lost" })).rejects.toThrow("disk full");
    expect(await runtime.query(api.tasks.listTasks, {})).toEqual([]);
    expect(disk.docs.size).toBe(0);
  });

  it("purges cancelled tasks past the recovery window when it opens", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T09:00:00Z"));
    const disk = memoryDisk();
    const first = await open(disk);
    const keep = await first.runtime.mutation(api.tasks.addTask, { title: "Keep" });
    const drop = await first.runtime.mutation(api.tasks.addTask, { title: "Drop" });
    await first.runtime.mutation(api.tasks.softDeleteTask, { taskId: drop });
    await first.close();

    // Inside the recovery window the cancelled task survives a reopen.
    vi.setSystemTime(new Date("2026-12-01T09:10:00Z"));
    await (await open(disk)).close();
    expect(disk.docs.has(drop)).toBe(true);

    vi.setSystemTime(new Date("2026-12-01T09:31:00Z"));
    await open(disk);
    expect(disk.docs.has(drop)).toBe(false);
    expect(disk.docs.has(keep)).toBe(true);
  });
});

describe("local store hooks", () => {
  it("loads a query, then follows mutations made through the hooks", async () => {
    const { store } = await open(memoryDisk());
    const { result } = renderHook(() => ({
      tasks: store.useQuery(api.tasks.listTasks, {}),
      addTask: store.useMutation(api.tasks.addTask),
    }));
    expect(result.current.tasks).toBeUndefined();
    await waitFor(() => expect(result.current.tasks).toEqual([]));

    await act(async () => {
      await result.current.addTask({ title: "From the hook" });
    });
    await waitFor(() => expect(result.current.tasks?.map((task) => task.title)).toEqual(["From the hook"]));
  });

  it("returns the same mutation function across renders", async () => {
    const { store } = await open(memoryDisk());
    const { result, rerender } = renderHook(() => store.useMutation(api.tasks.addTask));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    expect(result.current.withOptimisticUpdate(() => undefined)).toBe(first);
  });

  it("does not re-render when a commit leaves the result unchanged", async () => {
    const { store, runtime } = await open(memoryDisk());
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return store.useQuery(api.tasks.listTasks, { status: "cancelled" });
    });
    await waitFor(() => expect(result.current).toEqual([]));
    const settled = result.current;
    const rendersBefore = renders;

    await act(async () => {
      await runtime.mutation(api.tasks.addTask, { title: "Inbox only" });
      await runtime.idle();
    });
    expect(result.current).toBe(settled);
    expect(renders).toBe(rendersBefore);
  });

  it("skips queries given 'skip'", async () => {
    const { store } = await open(memoryDisk());
    const { result } = renderHook(() => store.useQuery(api.tasks.listTasks, "skip"));
    await act(async () => undefined);
    expect(result.current).toBeUndefined();
  });

  it("pages through a paginated query and reports its status", async () => {
    const { store, runtime } = await open(memoryDisk());
    await runtime.mutation(api.goals.upsert, { clientId: "g1", text: "Ship", createdAt: 1 });
    await runtime.mutation(api.tasks.bulkCreateTasks, {
      idempotencyKey: "pages",
      tasks: [
        { title: "A", goalClientId: "g1" },
        { title: "B", goalClientId: "g1" },
        { title: "C", goalClientId: "g1" },
      ],
    });

    const { result } = renderHook(() =>
      store.usePaginatedQuery(api.goals.listTasks, { goalClientId: "g1" }, { initialNumItems: 2 }),
    );
    expect(result.current.status).toBe("LoadingFirstPage");
    await waitFor(() => expect(result.current.status).toBe("CanLoadMore"));
    expect(result.current.results).toHaveLength(2);

    act(() => result.current.loadMore(2));
    await waitFor(() => expect(result.current.status).toBe("Exhausted"));
    expect(result.current.results).toHaveLength(3);
  });
});

describe("LocalQueryCache", () => {
  it("records errors for cloud-only functions", async () => {
    const { runtime } = await open(memoryDisk());
    const cache = new LocalQueryCache(runtime);
    const listener = vi.fn();
    const argsJson = encodeArgs({});
    cache.watch("users:getAccessState", argsJson, listener);
    await waitFor(() => expect(listener).toHaveBeenCalled());
    const state = cache.snapshot("users:getAccessState", argsJson);
    expect(state && "error" in state ? state.error : null).toBeInstanceOf(CloudOnlyError);
    cache.dispose();
  });

  it("re-runs an unwatched query when it is watched again after a change", async () => {
    const { runtime } = await open(memoryDisk());
    const cache = new LocalQueryCache(runtime);
    const argsJson = encodeArgs({});
    const first = vi.fn();
    const stop = cache.watch("tasks:listTasks", argsJson, first);
    await waitFor(() => expect(first).toHaveBeenCalled());
    stop();

    await runtime.mutation(api.tasks.addTask, { title: "While away" });
    await runtime.idle();
    const second = vi.fn();
    cache.watch("tasks:listTasks", argsJson, second);
    await waitFor(() => expect(second).toHaveBeenCalled());
    const state = cache.snapshot("tasks:listTasks", argsJson);
    expect(state && "value" in state ? state.value : null).toHaveLength(1);
    cache.dispose();
  });
});

describe("withCloudFallback", () => {
  const cloudOnlyQuery = makeFunctionReference<"query">("users:getAccessState");
  const cloudOnlyMutation = makeFunctionReference<"mutation">("users:requestCloudAccess");

  function fakeCloud() {
    const client = {
      query: vi.fn(async () => "cloud-query"),
      mutation: vi.fn(async () => "cloud-mutation"),
      action: vi.fn(async () => "cloud-action"),
    };
    const store = {
      kind: "convex",
      useQuery: vi.fn(() => "cloud-value"),
      useMutation: vi.fn(() => "cloud-mutation-fn"),
      useAction: vi.fn(() => "cloud-action-fn"),
      usePaginatedQuery: vi.fn(() => "cloud-pages"),
      useClient: () => client as unknown as StoreClient,
    } as unknown as PravahStore;
    return { store, client };
  }

  it("answers device functions locally and sends the rest to the cloud", async () => {
    const cloud = fakeCloud();
    const { store } = await open(memoryDisk(), cloud.store);
    const { result } = renderHook(() => ({
      local: store.useQuery(api.tasks.listTasks, {}),
      remote: store.useQuery(cloudOnlyQuery, {}),
      remoteMutation: store.useMutation(cloudOnlyMutation),
      client: store.useClient(),
    }));
    await waitFor(() => expect(result.current.local).toEqual([]));
    expect(result.current.remote).toBe("cloud-value");
    expect(result.current.remoteMutation).toBe("cloud-mutation-fn");

    await expect(result.current.client.query(cloudOnlyQuery, {})).resolves.toBe("cloud-query");
    expect(cloud.client.query).toHaveBeenCalledTimes(1);
    await expect(result.current.client.query(api.tasks.listTasks, {})).resolves.toEqual([]);
    expect(cloud.client.query).toHaveBeenCalledTimes(1);
  });
});
