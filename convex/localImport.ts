import { ConvexError, v } from "convex/values";
import type { MutationCtx } from "./_generated/server";
import { requireTokenIdentifier } from "./authHelpers";
import { mutation } from "./writeServer";

/**
 * The upload from a phone's local workspace to the cloud, once sync is
 * approved. The phone sends its documents in batches; each batch is safe to
 * send again, so an interrupted upload resumes by starting over.
 *
 * Writes go through `writeServer`, so the goal-progress and watch triggers
 * derive their rows exactly as for any other write. The upload only ever
 * adds: it never changes or deletes cloud data that is already there.
 */

const priority = v.optional(v.union(v.literal("p1"), v.literal("p2"), v.literal("p3")));

export const importedGoal = v.object({
  clientId: v.string(),
  text: v.string(),
  description: v.optional(v.string()),
  deadline: v.optional(v.string()),
  priority,
  completedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
});

/** A task as stored on the phone, minus its owner and image fields. */
export const importedTask = v.object({
  localId: v.string(),
  title: v.string(),
  description: v.optional(v.string()),
  type: v.optional(v.union(v.literal("open"), v.literal("deadline"))),
  scheduledDate: v.optional(v.string()),
  deadline: v.optional(v.string()),
  scheduledAt: v.optional(v.number()),
  time: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  position: v.number(),
  status: v.optional(v.union(v.literal("inbox"), v.literal("scheduled"), v.literal("completed"))),
  source: v.optional(v.union(v.literal("manual"), v.literal("ai-agent"), v.literal("gmail"), v.literal("gcal"))),
  estimatedMinutes: v.optional(v.number()),
  tags: v.optional(v.array(v.string())),
  priority,
  createdAt: v.number(),
  updatedAt: v.number(),
});

export const importedGoalLink = v.object({
  taskLocalId: v.string(),
  goalClientId: v.string(),
});

/** Sized for trigger fan-out: each task write also writes its watch row
 *  and goal-progress rows. */
export const IMPORT_LIMITS = { goals: 100, tasks: 50, goalLinks: 100 } as const;

export const CLOUD_ACCESS_REQUIRED = "cloud_access_required";

async function requireApprovedOwner(ctx: MutationCtx) {
  const owner = await requireTokenIdentifier(ctx);
  const user = await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", owner))
    .unique();
  // A ConvexError keeps its data in production, where messages are redacted.
  if (user?.cloudAccess !== true) throw new ConvexError(CLOUD_ACCESS_REQUIRED);
  return owner;
}

async function importedCloudId(ctx: MutationCtx, owner: string, localId: string) {
  const row = await ctx.db
    .query("localImports")
    .withIndex("by_owner_local", (q) => q.eq("ownerTokenIdentifier", owner).eq("localId", localId))
    .unique();
  return row?.cloudId ?? null;
}

export const importBatch = mutation({
  args: {
    goals: v.array(importedGoal),
    tasks: v.array(importedTask),
    goalLinks: v.array(importedGoalLink),
  },
  handler: async (ctx, args) => {
    const owner = await requireApprovedOwner(ctx);
    if (
      args.goals.length > IMPORT_LIMITS.goals ||
      args.tasks.length > IMPORT_LIMITS.tasks ||
      args.goalLinks.length > IMPORT_LIMITS.goalLinks
    ) {
      throw new Error("import_batch_too_large");
    }

    let goalsAdded = 0;
    for (const goal of args.goals) {
      const existing = await ctx.db
        .query("goals")
        .withIndex("by_owner_client_id", (q) => q.eq("ownerTokenIdentifier", owner).eq("clientId", goal.clientId))
        .first();
      if (existing) continue;
      await ctx.db.insert("goals", { ...goal, ownerTokenIdentifier: owner });
      goalsAdded += 1;
    }

    const taskIds: Array<{ localId: string; cloudId: string }> = [];
    let tasksAdded = 0;
    for (const { localId, ...task } of args.tasks) {
      let cloudId = await importedCloudId(ctx, owner, localId);
      if (!cloudId) {
        cloudId = await ctx.db.insert("tasks", {
          ...task,
          createdBy: owner,
          ownerTokenIdentifier: owner,
        });
        await ctx.db.insert("localImports", { ownerTokenIdentifier: owner, localId, cloudId });
        tasksAdded += 1;
      }
      taskIds.push({ localId, cloudId });
    }

    let goalLinksAdded = 0;
    for (const link of args.goalLinks) {
      const taskId = await importedCloudId(ctx, owner, link.taskLocalId);
      if (!taskId) continue;
      const existing = await ctx.db
        .query("goalLinks")
        .withIndex("by_owner_task", (q) => q.eq("ownerTokenIdentifier", owner).eq("taskId", taskId))
        .first();
      if (existing) continue;
      await ctx.db.insert("goalLinks", { taskId, goalClientId: link.goalClientId, ownerTokenIdentifier: owner });
      goalLinksAdded += 1;
    }

    return { taskIds, goalsAdded, tasksAdded, goalLinksAdded };
  },
});
