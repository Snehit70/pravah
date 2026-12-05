import type {
  OptionalRestArgsOrSkip,
  PaginatedQueryArgs,
  PaginatedQueryReference,
  ReactAction,
  ReactMutation,
  UsePaginatedQueryReturnType,
} from "convex/react";
import type { FunctionReference } from "convex/server";
import { convexStore } from "./convexStore";
import type { PravahStore, StoreClient } from "./types";

export type { PravahStore, StoreClient } from "./types";

/**
 * The store is chosen once, before the workspace tree mounts, and stays put
 * for that tree's lifetime. Hooks below always call into the same store, so
 * hook order never changes between renders. Switching stores means
 * remounting the workspace tree after calling `selectStore`.
 */
let activeStore: PravahStore = convexStore;

export function selectStore(store: PravahStore) {
  activeStore = store;
}

export function getActiveStore(): PravahStore {
  return activeStore;
}

export function useStoreQuery<Query extends FunctionReference<"query">>(
  query: Query,
  ...args: OptionalRestArgsOrSkip<Query>
): Query["_returnType"] | undefined {
  return activeStore.useQuery(query, ...args);
}

export function useStoreMutation<Mutation extends FunctionReference<"mutation">>(
  mutation: Mutation,
): ReactMutation<Mutation> {
  return activeStore.useMutation(mutation);
}

export function useStoreAction<Action extends FunctionReference<"action">>(
  action: Action,
): ReactAction<Action> {
  return activeStore.useAction(action);
}

export function useStorePaginatedQuery<Query extends PaginatedQueryReference>(
  query: Query,
  args: PaginatedQueryArgs<Query> | "skip",
  options: { initialNumItems: number },
): UsePaginatedQueryReturnType<Query> {
  return activeStore.usePaginatedQuery(query, args, options);
}

export function useStoreClient(): StoreClient {
  return activeStore.useClient();
}

export function useStoreAuth(): { isAuthenticated: boolean; isLoading: boolean } {
  return activeStore.useAuth();
}
