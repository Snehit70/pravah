import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";

type AuthCtx = QueryCtx | MutationCtx | ActionCtx;

// Convex has no Node types. `env` is optional: the phone may lack it.
declare const process: { env?: Record<string, string | undefined> };

/** The error data an unapproved owner gets. A `ConvexError` keeps its data
 *  in production, where error messages are redacted. */
export const CLOUD_ACCESS_REQUIRED = "cloud_access_required";

/**
 * The cloud access gate is on when the deployment sets
 * `CLOUD_ACCESS_ENFORCED=true` (`npx convex env set`). Off by default, so
 * the code ships inert and the flip is one env change, made after the
 * backfill (`users:backfillCloudAccess`). The phone's local runtime runs
 * these same handlers and never sees the variable, so local mode is never
 * gated.
 */
export function cloudAccessEnforced() {
  // Guarded: the phone may have no `process.env` at all.
  return typeof process !== "undefined" && process.env?.CLOUD_ACCESS_ENFORCED === "true";
}

/** Whether a users row approves this owner for the cloud. */
export async function ownerHasCloudAccess(ctx: Pick<QueryCtx, "db">, tokenIdentifier: string) {
  const user = await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", tokenIdentifier))
    .unique();
  return user?.cloudAccess === true;
}

/** Throws `cloud_access_required` when the gate is on and the owner is not
 *  approved. Actions read the users row through an internal query. */
export async function requireCloudAccess(ctx: AuthCtx, tokenIdentifier: string) {
  if (!cloudAccessEnforced()) return;
  const approved =
    "db" in ctx && ctx.db
      ? await ownerHasCloudAccess(ctx, tokenIdentifier)
      : await (ctx as ActionCtx).runQuery(internal.users.hasCloudAccess, { tokenIdentifier });
  if (!approved) throw new ConvexError(CLOUD_ACCESS_REQUIRED);
}

/** The signed-in identity, ungated. Only for the functions an unapproved
 *  user must reach: creating the users row and asking for access. */
export async function requireIdentity(ctx: AuthCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error("Not authenticated");
  }
  return identity;
}

/** The owner for every owner-scoped function. Checks cloud access. */
export async function requireTokenIdentifier(ctx: AuthCtx) {
  const identity = await requireIdentity(ctx);
  await requireCloudAccess(ctx, identity.tokenIdentifier);
  return identity.tokenIdentifier;
}
