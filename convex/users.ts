import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, query, type MutationCtx } from "./_generated/server";
import { internalMutation, mutation } from "./writeServer";
import { cloudAccessEnforced, ownerHasCloudAccess, requireIdentity, requireTokenIdentifier } from "./authHelpers";

export type CloudAccessState = "none" | "pending" | "approved";

/** Pure: the cloud-sync access state a users row implies. */
export function cloudAccessState(user: Pick<Doc<"users">, "cloudAccess" | "cloudAccessRequestedAt"> | null) {
  if (user?.cloudAccess === true) return "approved" as const;
  if (user?.cloudAccessRequestedAt !== undefined) return "pending" as const;
  return "none" as const;
}

type Identity = Awaited<ReturnType<typeof requireIdentity>>;

function userFieldsFrom(identity: Identity) {
  return {
    tokenIdentifier: identity.tokenIdentifier,
    email: identity.email,
    image: identity.pictureUrl,
    name:
      identity.name ??
      (typeof identity.email === "string" ? identity.email.split("@")[0] : undefined),
  };
}

export const store = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx);

    const existingUser = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
      .unique();

    const userFields = userFieldsFrom(identity);

    if (existingUser) {
      await ctx.db.patch(existingUser._id, userFields);
      return existingUser._id;
    }

    return await ctx.db.insert("users", userFields);
  },
});

/**
 * Records a cloud-sync request from a signed-in local-mode user. Idempotent:
 * the first request time is kept, and an approved user stays approved.
 * Approval itself is a manual `cloudAccess: true` flip in the dashboard.
 */
export const requestCloudAccess = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx);
    const existingUser = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
      .unique();

    if (!existingUser) {
      const requestedAt = Date.now();
      await ctx.db.insert("users", { ...userFieldsFrom(identity), cloudAccessRequestedAt: requestedAt });
      return { state: "pending" as const, requestedAt };
    }

    const state = cloudAccessState(existingUser);
    if (state !== "none") {
      return { state, requestedAt: existingUser.cloudAccessRequestedAt };
    }

    const requestedAt = Date.now();
    await ctx.db.patch(existingUser._id, { cloudAccessRequestedAt: requestedAt });
    return { state: "pending" as const, requestedAt };
  },
});

/**
 * The signed-in user's cloud-sync state. Reads one row by index. Ungated, so
 * an unapproved user can see their request. `enforced` says whether the
 * server turns unapproved users away; clients show a pending screen then.
 */
export const getAccessState = query({
  args: {},
  handler: async (ctx) => {
    const { tokenIdentifier } = await requireIdentity(ctx);
    const user = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", tokenIdentifier))
      .unique();
    return {
      state: cloudAccessState(user),
      requestedAt: user?.cloudAccessRequestedAt,
      enforced: cloudAccessEnforced(),
    };
  },
});

/** The access check for actions, which have no database. */
export const hasCloudAccess = internalQuery({
  args: { tokenIdentifier: v.string() },
  handler: (ctx, { tokenIdentifier }) => ownerHasCloudAccess(ctx, tokenIdentifier),
});

type OwnerCtx = Pick<MutationCtx, "db">;

/**
 * The first owner after `after` in each owner-scoped table that marks cloud
 * use. `gt` skips rows with no owner (they sort before every string).
 */
const NEXT_OWNER: Array<(ctx: OwnerCtx, after: string) => Promise<string | undefined>> = [
  async (ctx, after) =>
    (await ctx.db.query("tasks").withIndex("by_owner", (q) => q.gt("ownerTokenIdentifier", after)).first())
      ?.ownerTokenIdentifier,
  async (ctx, after) =>
    (await ctx.db.query("goals").withIndex("by_owner", (q) => q.gt("ownerTokenIdentifier", after)).first())
      ?.ownerTokenIdentifier,
  async (ctx, after) =>
    (
      await ctx.db
        .query("automationCredentials")
        .withIndex("by_owner", (q) => q.gt("ownerTokenIdentifier", after))
        .first()
    )?.ownerTokenIdentifier,
  async (ctx, after) =>
    (await ctx.db.query("googleAccounts").withIndex("by_owner", (q) => q.gt("ownerTokenIdentifier", after)).first())
      ?.ownerTokenIdentifier,
];

/**
 * Approves everyone who used the cloud before the gate, so turning it on
 * locks no one out. Run it before setting `CLOUD_ACCESS_ENFORCED`, and again
 * right before, to catch sign-ups in between:
 * `npx convex run users:backfillCloudAccess`. Idempotent.
 *
 * Approved: every owner with Tasks, Goals, automation credentials or a
 * Google account, and every users row that never asked for access (they
 * signed up on the cloud before local mode existed). Not approved: users
 * whose only trace is a sync request from a local workspace, and rows set
 * to `false` by hand.
 */
export const backfillCloudAccess = internalMutation({
  args: {},
  handler: async (ctx) => {
    const owners = new Set<string>();
    for (const nextOwner of NEXT_OWNER) {
      // Skip ahead one owner at a time instead of reading every row.
      let owner = await nextOwner(ctx, "");
      while (owner !== undefined) {
        owners.add(owner);
        owner = await nextOwner(ctx, owner);
      }
    }

    let approved = 0;
    let created = 0;
    const users = await ctx.db.query("users").collect();
    const seen = new Set<string>();
    for (const user of users) {
      seen.add(user.tokenIdentifier);
      if (user.cloudAccess !== undefined) continue;
      const usedCloud = owners.has(user.tokenIdentifier) || user.cloudAccessRequestedAt === undefined;
      if (!usedCloud) continue;
      await ctx.db.patch(user._id, { cloudAccess: true });
      approved += 1;
    }
    for (const owner of owners) {
      if (seen.has(owner)) continue;
      await ctx.db.insert("users", { tokenIdentifier: owner, cloudAccess: true });
      created += 1;
    }
    return { owners: owners.size, approved, created };
  },
});

const LEGACY_TABLES = [
  "tasks",
  "integrations",
  "syncCursors",
  "externalTaskMappings",
  "reviewQueue",
  "syncRuns",
] as const;

type LegacyTable = (typeof LEGACY_TABLES)[number];

/**
 * Gives every ownerless row in one table to `tokenIdentifier`. Reads through
 * the table's owner-leading index (a missing field indexes as undefined)
 * instead of scanning the whole table. Returns how many rows it adopted.
 */
async function adoptUnownedRows(ctx: MutationCtx, table: LegacyTable, tokenIdentifier: string) {
  const owner = { ownerTokenIdentifier: tokenIdentifier };
  let adopted = 0;
  switch (table) {
    case "tasks":
      for (const row of await ctx.db
        .query("tasks")
        .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", undefined))
        .collect()) {
        await ctx.db.patch(row._id, owner);
        adopted += 1;
      }
      return adopted;
    case "integrations":
      for (const row of await ctx.db
        .query("integrations")
        .withIndex("by_owner_provider", (q) => q.eq("ownerTokenIdentifier", undefined))
        .collect()) {
        await ctx.db.patch(row._id, owner);
        adopted += 1;
      }
      return adopted;
    case "syncCursors":
      for (const row of await ctx.db
        .query("syncCursors")
        .withIndex("by_owner_provider", (q) => q.eq("ownerTokenIdentifier", undefined))
        .collect()) {
        await ctx.db.patch(row._id, owner);
        adopted += 1;
      }
      return adopted;
    case "externalTaskMappings":
      for (const row of await ctx.db
        .query("externalTaskMappings")
        .withIndex("by_owner_provider_external_id", (q) => q.eq("ownerTokenIdentifier", undefined))
        .collect()) {
        await ctx.db.patch(row._id, owner);
        adopted += 1;
      }
      return adopted;
    case "reviewQueue":
      for (const row of await ctx.db
        .query("reviewQueue")
        .withIndex("by_owner_status", (q) => q.eq("ownerTokenIdentifier", undefined))
        .collect()) {
        await ctx.db.patch(row._id, owner);
        adopted += 1;
      }
      return adopted;
    case "syncRuns":
      for (const row of await ctx.db
        .query("syncRuns")
        .withIndex("by_owner_status", (q) => q.eq("ownerTokenIdentifier", undefined))
        .collect()) {
        await ctx.db.patch(row._id, owner);
        adopted += 1;
      }
      return adopted;
  }
}

/**
 * One-time adoption of pre-auth rows that have no owner. Only an approved
 * cloud user may adopt them: an unapproved sign-in (a local-mode user asking
 * for sync) must never take ownership of someone else's legacy data.
 */
export const claimLegacyData = mutation({
  args: {},
  handler: async (ctx) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const existingUser = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", tokenIdentifier))
      .unique();

    if (existingUser?.legacyDataClaimedAt || existingUser?.cloudAccess !== true) {
      return {
        claimed: false,
        skipped: true,
      };
    }

    const claimedAt = Date.now();
    const counts: Record<LegacyTable, number> = {
      tasks: 0,
      integrations: 0,
      syncCursors: 0,
      externalTaskMappings: 0,
      reviewQueue: 0,
      syncRuns: 0,
    };

    for (const table of LEGACY_TABLES) {
      counts[table] = await adoptUnownedRows(ctx, table, tokenIdentifier);
    }

    await ctx.db.patch(existingUser._id, { legacyDataClaimedAt: claimedAt });

    return {
      claimed: true,
      skipped: false,
      counts,
      claimedAt,
    };
  },
});
