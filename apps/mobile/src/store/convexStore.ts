import * as convexReact from "convex/react";
import type { PravahStore } from "./types";

/**
 * Today's cloud data path, unchanged: every call goes straight to the Convex
 * React hooks, so "skip" timing, caching and auth behaviour stay as they were.
 * Hooks are looked up at call time, not captured at import.
 */
export const convexStore: PravahStore = {
  kind: "convex",
  useQuery(query, ...args) {
    return convexReact.useQuery(query, ...args);
  },
  useMutation(mutation) {
    return convexReact.useMutation(mutation);
  },
  useAction(action) {
    return convexReact.useAction(action);
  },
  usePaginatedQuery(query, args, options) {
    return convexReact.usePaginatedQuery(query, args, options);
  },
  useClient() {
    return convexReact.useConvex();
  },
  useAuth() {
    return convexReact.useConvexAuth();
  },
};
