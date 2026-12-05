import { afterEach, describe, expect, it, vi } from "vitest";

const useQueryMock = vi.fn((..._args: unknown[]) => "convex-query-result");
const useMutationMock = vi.fn((..._args: unknown[]) => "convex-mutation");
const useActionMock = vi.fn((..._args: unknown[]) => "convex-action");
const usePaginatedQueryMock = vi.fn((..._args: unknown[]) => "convex-paginated");
const useConvexMock = vi.fn(() => "convex-client");

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (...args: unknown[]) => useMutationMock(...args),
  useAction: (...args: unknown[]) => useActionMock(...args),
  usePaginatedQuery: (...args: unknown[]) => usePaginatedQueryMock(...args),
  useConvex: () => useConvexMock(),
}));

import type { FunctionReference } from "convex/server";
import {
  getActiveStore,
  selectStore,
  useStoreAction,
  useStoreClient,
  useStoreMutation,
  useStorePaginatedQuery,
  useStoreQuery,
  type PravahStore,
} from "../store";
import { convexStore } from "../store/convexStore";

// The store only forwards references, so opaque stand-ins are enough here.
const queryRef = { ref: "tasks.getTimeline" } as unknown as FunctionReference<"query">;
const mutationRef = { ref: "tasks.addTask" } as unknown as FunctionReference<"mutation">;
const actionRef = { ref: "gmailScan.scan" } as unknown as FunctionReference<"action">;
const paginatedRef = { ref: "goals.listTasks" } as unknown as Parameters<
  typeof useStorePaginatedQuery
>[0];

afterEach(() => {
  selectStore(convexStore);
  vi.clearAllMocks();
});

describe("store seam", () => {
  it("defaults to the Convex store", () => {
    expect(getActiveStore()).toBe(convexStore);
    expect(getActiveStore().kind).toBe("convex");
  });

  it("passes query arguments, including skip, straight to Convex", () => {
    expect(useStoreQuery(queryRef, { start: "2026-12-01" })).toBe("convex-query-result");
    useStoreQuery(queryRef, "skip");
    expect(useQueryMock.mock.calls).toEqual([
      [queryRef, { start: "2026-12-01" }],
      [queryRef, "skip"],
    ]);
  });

  it("passes mutations, actions, paginated queries and the client through", () => {
    expect(useStoreMutation(mutationRef)).toBe("convex-mutation");
    expect(useStoreAction(actionRef)).toBe("convex-action");
    expect(useStorePaginatedQuery(paginatedRef, "skip", { initialNumItems: 20 })).toBe(
      "convex-paginated",
    );
    expect(useStoreClient()).toBe("convex-client");
    expect(useMutationMock).toHaveBeenCalledWith(mutationRef);
    expect(useActionMock).toHaveBeenCalledWith(actionRef);
    expect(usePaginatedQueryMock).toHaveBeenCalledWith(paginatedRef, "skip", { initialNumItems: 20 });
  });

  it("routes every hook to the selected store and never to Convex", () => {
    const local: PravahStore = {
      kind: "local",
      useQuery: vi.fn(() => "local-query-result"),
      useMutation: vi.fn(),
      useAction: vi.fn(),
      usePaginatedQuery: vi.fn(),
      useClient: vi.fn(),
    } as unknown as PravahStore;
    selectStore(local);

    expect(useStoreQuery(queryRef, {})).toBe("local-query-result");
    useStoreMutation(mutationRef);
    useStoreAction(actionRef);
    useStorePaginatedQuery(paginatedRef, {}, { initialNumItems: 5 });
    useStoreClient();

    expect(local.useQuery).toHaveBeenCalledWith(queryRef, {});
    expect(local.useMutation).toHaveBeenCalledWith(mutationRef);
    expect(local.useAction).toHaveBeenCalledWith(actionRef);
    expect(local.usePaginatedQuery).toHaveBeenCalledWith(paginatedRef, {}, { initialNumItems: 5 });
    expect(local.useClient).toHaveBeenCalled();
    for (const convexHook of [useQueryMock, useMutationMock, useActionMock, usePaginatedQueryMock, useConvexMock]) {
      expect(convexHook).not.toHaveBeenCalled();
    }
  });
});
