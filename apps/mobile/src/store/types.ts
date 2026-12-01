import type {
  ConvexReactClient,
  OptionalRestArgsOrSkip,
  PaginatedQueryArgs,
  PaginatedQueryReference,
  ReactAction,
  ReactMutation,
  UsePaginatedQueryReturnType,
} from "convex/react";
import type { FunctionReference } from "convex/server";

/** The imperative calls the app makes outside hooks (e.g. a one-off fetch). */
export type StoreClient = Pick<ConvexReactClient, "query" | "mutation" | "action">;

/**
 * Where workspace data lives: Convex (cloud mode) or the device (local mode).
 *
 * The Convex function references are the contract. A store answers
 * `api.tasks.getTimeline` with the same argument and result shapes whether it
 * reads Convex or SQLite, so call sites never branch on the mode.
 */
export interface PravahStore {
  readonly kind: "convex" | "local";
  useQuery<Query extends FunctionReference<"query">>(
    query: Query,
    ...args: OptionalRestArgsOrSkip<Query>
  ): Query["_returnType"] | undefined;
  useMutation<Mutation extends FunctionReference<"mutation">>(
    mutation: Mutation,
  ): ReactMutation<Mutation>;
  useAction<Action extends FunctionReference<"action">>(action: Action): ReactAction<Action>;
  usePaginatedQuery<Query extends PaginatedQueryReference>(
    query: Query,
    args: PaginatedQueryArgs<Query> | "skip",
    options: { initialNumItems: number },
  ): UsePaginatedQueryReturnType<Query>;
  useClient(): StoreClient;
  /** Whether functions may run now: Convex's auth state in the cloud, always
   *  ready on the device. */
  useAuth(): { isAuthenticated: boolean; isLoading: boolean };
}
