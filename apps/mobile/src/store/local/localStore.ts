import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactAction, ReactMutation, UsePaginatedQueryReturnType } from "convex/react";
import { getFunctionName, makeFunctionReference, type FunctionReference } from "convex/server";
import type { PravahStore, StoreClient } from "../types";
import { encodeArgs, LocalQueryCache, type QueryState } from "./localQueryCache";
import type { FunctionKind, LocalRuntime } from "./localRuntime";

/**
 * The store that answers the app's Convex references from the device.
 *
 * Hooks key everything by function name, never by the reference object:
 * `api.tasks.addTask` builds a new proxy on every access, so keying by the
 * object would hand out a new mutation function on every render. Convex's
 * own hooks do the same.
 *
 * Differences from Convex that callers can notice: none intended. Results
 * load asynchronously (undefined first, as with Convex), errors throw during
 * render, and optimistic updates are unnecessary because local writes land
 * before the next render.
 */

const SKIP = "skip";

function useLocalQueryState(cache: LocalQueryCache, name: string, argsJson: string | null) {
  const subscribe = useCallback(
    (notify: () => void) => (argsJson === null ? () => undefined : cache.watch(name, argsJson, notify)),
    [cache, name, argsJson],
  );
  const getSnapshot = useCallback(
    (): QueryState | undefined => (argsJson === null ? undefined : cache.snapshot(name, argsJson)),
    [cache, name, argsJson],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function unwrap(state: QueryState | undefined) {
  if (!state) return undefined;
  if ("error" in state) throw state.error;
  return state.value;
}

type PageResult = { page: unknown[]; isDone: boolean };

export function createLocalStore(runtime: LocalRuntime): PravahStore & { dispose(): void } {
  const cache = new LocalQueryCache(runtime);

  const client = {
    query: (ref: FunctionReference<"query">, args?: Record<string, unknown>) => runtime.query(ref, args),
    mutation: (ref: FunctionReference<"mutation">, args?: Record<string, unknown>) => runtime.mutation(ref, args),
    action: (ref: FunctionReference<"action">, args?: Record<string, unknown>) => runtime.action(ref, args),
  } as unknown as StoreClient;

  return {
    kind: "local",

    useQuery(query, ...args) {
      const name = getFunctionName(query);
      const argsJson = args[0] === SKIP ? null : encodeArgs(args[0] as Record<string, unknown> | undefined);
      return unwrap(useLocalQueryState(cache, name, argsJson)) as never;
    },

    useMutation(mutation) {
      const name = getFunctionName(mutation);
      return useMemo(() => {
        const ref = makeFunctionReference<"mutation">(name);
        const run = ((args?: Record<string, unknown>) => runtime.mutation(ref, args)) as unknown as ReactMutation<typeof mutation>;
        run.withOptimisticUpdate = () => run;
        return run;
      }, [name]);
    },

    useAction(action) {
      const name = getFunctionName(action);
      return useMemo(() => {
        const ref = makeFunctionReference<"action">(name);
        return ((args?: Record<string, unknown>) => runtime.action(ref, args)) as ReactAction<typeof action>;
      }, [name]);
    },

    usePaginatedQuery(query, args, options) {
      const name = getFunctionName(query);
      const baseJson = args === SKIP ? null : encodeArgs(args as Record<string, unknown>);
      // One query that grows: page size is everything loaded so far, from the
      // start. Local reads are cheap, and it keeps every row live.
      const [loaded, setLoaded] = useState({ baseJson, numItems: options.initialNumItems });
      const numItems = loaded.baseJson === baseJson ? loaded.numItems : options.initialNumItems;
      if (loaded.baseJson !== baseJson) setLoaded({ baseJson, numItems });
      const argsJson =
        baseJson === null
          ? null
          : encodeArgs({
              ...(JSON.parse(baseJson) as Record<string, unknown>),
              paginationOpts: { numItems, cursor: null },
            });
      const current = unwrap(useLocalQueryState(cache, name, argsJson)) as PageResult | undefined;

      // While a bigger page loads, keep showing the smaller one.
      const [shown, setShown] = useState<{ baseJson: string | null; result: PageResult } | null>(null);
      if (current && (shown?.result !== current || shown.baseJson !== baseJson)) {
        setShown({ baseJson, result: current });
      }
      const previous = shown && shown.baseJson === baseJson ? shown.result : undefined;
      const result = current ?? previous;

      const canLoadMore = Boolean(current && !current.isDone);
      const loadMore = useCallback(
        (count: number) => {
          if (!canLoadMore) return;
          setLoaded((state) => ({ baseJson: state.baseJson, numItems: state.numItems + count }));
        },
        [canLoadMore],
      );

      if (baseJson === null || !result) {
        return { results: [], status: "LoadingFirstPage", isLoading: true, loadMore } as unknown as UsePaginatedQueryReturnType<typeof query>;
      }
      if (!current) {
        return { results: result.page, status: "LoadingMore", isLoading: true, loadMore } as unknown as UsePaginatedQueryReturnType<typeof query>;
      }
      return {
        results: current.page,
        status: current.isDone ? "Exhausted" : "CanLoadMore",
        isLoading: false,
        loadMore,
      } as unknown as UsePaginatedQueryReturnType<typeof query>;
    },

    useClient() {
      return client;
    },

    dispose() {
      cache.dispose();
    },
  };
}

/**
 * Local data for what the device can run, `cloud` for the rest. Only the
 * LocalStore dev flag uses this; real local mode never reaches Convex.
 *
 * A call site always names the same function, so it always picks the same
 * store and hook order stays fixed, as with `getActiveStore()`.
 */
export function withCloudFallback(local: PravahStore, runtime: LocalRuntime, cloud: PravahStore): PravahStore {
  const pick = (ref: FunctionReference<FunctionKind, "public" | "internal">) =>
    runtime.supports(ref) ? local : cloud;
  return {
    kind: "local",
    useQuery(query, ...args) {
      return pick(query).useQuery(query, ...args);
    },
    useMutation(mutation) {
      return pick(mutation).useMutation(mutation);
    },
    useAction(action) {
      return pick(action).useAction(action);
    },
    usePaginatedQuery(query, args, options) {
      return pick(query).usePaginatedQuery(query, args, options);
    },
    useClient() {
      const localClient = local.useClient();
      const cloudClient = cloud.useClient();
      return useMemo(() => {
        const route = (ref: FunctionReference<FunctionKind, "public" | "internal">) =>
          runtime.supports(ref) ? localClient : cloudClient;
        type Ref<Kind extends FunctionKind> = FunctionReference<Kind>;
        type Args = Record<string, unknown> | undefined;
        const routed = {
          query: (ref: Ref<"query">, args: Args) => route(ref).query(ref, args ?? {}),
          mutation: (ref: Ref<"mutation">, args: Args) => route(ref).mutation(ref, args ?? {}),
          action: (ref: Ref<"action">, args: Args) => route(ref).action(ref, args ?? {}),
        };
        return routed as unknown as StoreClient;
      }, [localClient, cloudClient]);
    },
  };
}
