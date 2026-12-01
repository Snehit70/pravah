import { query } from "./_generated/server";
import { internalMutation, mutation } from "./writeServer";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { PaginationOptions } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { cloudAccessEnforced, ownerHasCloudAccess, requireTokenIdentifier } from "./authHelpers";
import { runIdempotentMutation } from "./automationIdempotency";
import { claimStagedImagesForTask, getClaimedTaskForUpload } from "./taskImages";
import { ensureTaskImageCleanupTombstone } from "./taskImageCleanup";
import {
  getPriorityRank,
  getTaskCancelledAt,
  getTaskCompletedAt,
  getTaskDeadline,
  getTaskState,
  isCancelledTask,
  isCompletedTask,
  isInboxTask,
  isNativeTask,
  isTimelineTask,
  type LegacyTaskStatus,
  toCanonicalTaskShape,
} from "./taskLifecycle";

type TaskCtx = QueryCtx | MutationCtx;
type ListTasksArgs = {
  date?: string;
  status?: LegacyTaskStatus | "active";
  before?: string;
  after?: string;
};
type AddTaskArgs = {
  title: string;
  description?: string;
  deadline?: string;
  time?: string;
  source?: "manual" | "ai-agent" | "gmail" | "gcal";
  estimatedMinutes?: number;
  tags?: string[];
  priority?: "p1" | "p2" | "p3";
  imageUploadId?: string;
  imageUploadIds?: string[];
  imageInputs?: Array<{ uploadId: string; caption?: string }>;
};
type MoveTaskArgs = {
  taskId: Id<"tasks">;
  targetDate: string;
  position?: number;
};

async function getOwnedTask(
  ctx: TaskCtx,
  taskId: Id<"tasks">,
  tokenIdentifier: string
) {
  const task = await ctx.db.get(taskId);
  if (!task || task.ownerTokenIdentifier !== tokenIdentifier) {
    throw new Error("Task not found");
  }
  return task;
}

async function listOwnedTasks(ctx: TaskCtx, tokenIdentifier: string) {
  return await ctx.db
    .query("tasks")
    .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", tokenIdentifier))
    .collect();
}

async function listTasksByExactDeadline(
  ctx: TaskCtx,
  tokenIdentifier: string,
  deadline: string | undefined
) {
  return await ctx.db
    .query("tasks")
    .withIndex("by_owner_deadline_position", (q) =>
      q.eq("ownerTokenIdentifier", tokenIdentifier).eq("deadline", deadline)
    )
    .collect();
}

// Timestamp equality excludes canonical history in the index itself. Legacy
// status-only records are still checked by the lifecycle helpers below.
function activeTaskQuery(ctx: TaskCtx, owner: string) {
  return ctx.db.query("tasks").withIndex("by_owner_active_deadline", (q) =>
    q.eq("ownerTokenIdentifier", owner)
      .eq("completedAt", undefined).eq("cancelledAt", undefined)
  );
}

async function listActiveTasksByDeadline(
  ctx: TaskCtx, owner: string,
  args: { exact?: string; inbox?: boolean; startDate?: string; endDate?: string } = {}
) {
  return ctx.db.query("tasks").withIndex("by_owner_active_deadline", (q) => {
    const active = q.eq("ownerTokenIdentifier", owner)
      .eq("completedAt", undefined).eq("cancelledAt", undefined);
    if (args.inbox || args.exact !== undefined) return active.eq("deadline", args.exact);
    return active.gte("deadline", args.startDate ?? "").lte("deadline", args.endDate ?? "\uffff");
  }).collect();
}

async function listTasksByLegacyStatus(
  ctx: TaskCtx,
  tokenIdentifier: string,
  status: LegacyTaskStatus
) {
  if (status === "completed") return ctx.db.query("tasks")
    .withIndex("by_owner_legacy_completed", q => q.eq("ownerTokenIdentifier", tokenIdentifier)
      .eq("status", status).eq("completedAt", undefined)).collect();
  if (status === "cancelled") return ctx.db.query("tasks")
    .withIndex("by_owner_legacy_cancelled", q => q.eq("ownerTokenIdentifier", tokenIdentifier)
      .eq("status", status).eq("cancelledAt", undefined)).collect();
  return await ctx.db
    .query("tasks")
    .withIndex("by_owner_status", (q) =>
      q.eq("ownerTokenIdentifier", tokenIdentifier).eq("status", status)
    )
    .collect();
}

// Select only legacy scheduled dates. Canonical inbox records cannot enter
// this range, while imports retain their compatibility behavior.
function legacyTimelineQuery(ctx: TaskCtx, owner: string, args: {
  exact?: string; startDate?: string; endDate?: string;
} = {}) {
  return ctx.db.query("tasks").withIndex("by_owner_active_legacy_date", q => {
    const prefix = q.eq("ownerTokenIdentifier", owner).eq("completedAt", undefined)
      .eq("cancelledAt", undefined).eq("deadline", undefined);
    return args.exact !== undefined ? prefix.eq("scheduledDate", args.exact)
      : prefix.gte("scheduledDate", args.startDate ?? "").lte("scheduledDate", args.endDate ?? "\uffff");
  });
}

async function listTasksByCompletedAtRange(
  ctx: TaskCtx,
  tokenIdentifier: string,
  args: { startMs?: number; endMs?: number } = {}
) {
  const startMs = args.startMs ?? 0;
  const endMs = args.endMs;
  return await ctx.db
    .query("tasks")
    .withIndex("by_owner_completed_at", (q) => {
      const byOwner = q
        .eq("ownerTokenIdentifier", tokenIdentifier)
        .gte("completedAt", startMs);
      return endMs === undefined ? byOwner : byOwner.lt("completedAt", endMs);
    })
    .collect();
}

async function listTasksByCancelledAtRange(
  ctx: TaskCtx,
  tokenIdentifier: string,
  args: { startMs?: number; endMs?: number } = {}
) {
  const startMs = args.startMs ?? 0;
  const endMs = args.endMs;
  return await ctx.db
    .query("tasks")
    .withIndex("by_owner_cancelled_at", (q) => {
      const byOwner = q
        .eq("ownerTokenIdentifier", tokenIdentifier)
        .gte("cancelledAt", startMs);
      return endMs === undefined ? byOwner : byOwner.lt("cancelledAt", endMs);
    })
    .collect();
}

function dedupeTasks(tasks: Doc<"tasks">[]) {
  const seen = new Set<string>();
  return tasks.filter((task) => {
    const key = String(task._id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function getTaskPositionLane(
  task: Pick<
    Doc<"tasks">,
    "deadline" | "scheduledDate" | "completedAt" | "cancelledAt" | "status" | "updatedAt" | "priority"
  >
) {
  const lifecycleLane = getTaskCompletedAt(task) === undefined ? "active" : "completed";
  const deadline = getTaskDeadline(task) ?? "inbox";
  return `${lifecycleLane}:${deadline}:${task.priority ?? "none"}`;
}

async function restoreTasksAtOriginalPositions(
  ctx: MutationCtx,
  tokenIdentifier: string,
  tasksToRestore: Doc<"tasks">[]
) {
  const restoringIds = new Set(tasksToRestore.map((task) => String(task._id)));
  const restoredTasksByLane = new Map<string, Doc<"tasks">[]>();

  for (const task of tasksToRestore) {
    const lane = getTaskPositionLane(task);
    const laneTasks = restoredTasksByLane.get(lane) ?? [];
    laneTasks.push(task);
    restoredTasksByLane.set(lane, laneTasks);
  }

  const activeTasks = (await listOwnedTasks(ctx, tokenIdentifier)).filter(
    (task) => !restoringIds.has(String(task._id)) && !isCancelledTask(task)
  );
  const activePlans = activeTasks.map((task) => ({ task, position: task.position }));
  const restoredPositionPatches = new Map<string, number>();

  for (const [lane, laneTasks] of restoredTasksByLane.entries()) {
    const laneActivePlans = activePlans.filter(
      ({ task }) => getTaskPositionLane(task) === lane
    );
    const occupiedRestoredPositions = new Set<number>();

    for (const task of [...laneTasks].sort((left, right) => left.position - right.position)) {
      let position = task.position;
      while (occupiedRestoredPositions.has(position)) position += 1;
      occupiedRestoredPositions.add(position);
      if (position !== task.position) restoredPositionPatches.set(String(task._id), position);

      for (const activePlan of laneActivePlans) {
        if (activePlan.position >= position) activePlan.position += 1;
      }
    }
  }

  const positionPatches = activePlans.filter(
    ({ task, position }) => position !== task.position
  );
  const updatedAt = Date.now();

  for (const { task, position } of positionPatches) {
    await ctx.db.patch(task._id, { position, updatedAt });
  }

  for (const task of tasksToRestore) {
    await ctx.db.patch(task._id, {
      cancelledAt: undefined,
      updatedAt,
      ...(restoredPositionPatches.has(String(task._id))
        ? { position: restoredPositionPatches.get(String(task._id)) }
        : {}),
    });
  }
}

async function getNextPositionForLane(
  ctx: TaskCtx,
  tokenIdentifier: string,
  deadline?: string
) {
  const deadlineIndex = ctx.db
    .query("tasks")
    .withIndex("by_owner_deadline_position", (q) =>
      q.eq("ownerTokenIdentifier", tokenIdentifier).eq("deadline", deadline)
    );

  if ("order" in deadlineIndex && typeof deadlineIndex.order === "function") {
    const latestTask = await deadlineIndex.order("desc").first();
    return (latestTask?.position ?? -1) + 1;
  }

  const tasks = await listTasksByExactDeadline(ctx, tokenIdentifier, deadline);
  return (
    tasks
      .filter((task) => !isCancelledTask(task) && !isCompletedTask(task))
      .reduce((maxPosition, task) => Math.max(maxPosition, task.position), -1) + 1
  );
}

async function migrateNativeTaskRows(
  ctx: MutationCtx,
  tasks: Doc<"tasks">[]
) {
  const migratedTaskIds: Id<"tasks">[] = [];

  for (const task of tasks) {
    if (!isNativeTask(task)) continue;
    const nextDeadline = task.scheduledDate ?? task.deadline;
    const nextCompletedAt = getTaskCompletedAt(task);
    const nextCancelledAt = getTaskCancelledAt(task);

    await ctx.db.patch(task._id, {
      deadline: nextDeadline,
      scheduledAt: task.scheduledAt ?? task.createdAt,
      completedAt: nextCompletedAt,
      cancelledAt: nextCancelledAt,
      scheduledDate: undefined,
      status: undefined,
      type: undefined,
      updatedAt: task.updatedAt,
    });
    migratedTaskIds.push(task._id);
  }

  return {
    migratedCount: migratedTaskIds.length,
    migratedTaskIds,
  };
}

async function migrateNativeTasksForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string
) {
  return migrateNativeTaskRows(ctx, await listOwnedTasks(ctx, tokenIdentifier));
}

export const listTasks = query({
  args: {
    date: v.optional(v.string()),
    status: v.optional(
      v.union(
        v.literal("inbox"),
        v.literal("scheduled"),
        v.literal("completed"),
        v.literal("cancelled")
      )
    ),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    return listTasksForOwner(ctx, tokenIdentifier, args);
  },
});

export async function listTasksForOwner(
  ctx: QueryCtx,
  tokenIdentifier: string,
  args: ListTasksArgs
) {
  let tasks: Doc<"tasks">[];

  if (args.status === "active") {
    tasks = args.date || args.before || args.after
      ? dedupeTasks((await Promise.all([
          listActiveTasksByDeadline(ctx, tokenIdentifier, { exact: args.date, startDate: args.after, endDate: args.before }),
          listActiveTasksByDeadline(ctx, tokenIdentifier, { inbox: true }),
        ])).flat())
      : await activeTaskQuery(ctx, tokenIdentifier).collect();
  } else if (args.status === "inbox") {
    const [inboxCandidates, legacyInboxTasks] = await Promise.all([
      args.date
        ? Promise.resolve([])
        : listActiveTasksByDeadline(ctx, tokenIdentifier, { inbox: true }),
      Promise.resolve([]),
    ]);
    tasks = dedupeTasks([...inboxCandidates, ...legacyInboxTasks]);
  } else if (args.status === "scheduled") {
    const [deadlineTasks, legacyScheduledTasks] = await Promise.all([
      args.date
        ? listActiveTasksByDeadline(ctx, tokenIdentifier, { exact: args.date })
        : listActiveTasksByDeadline(ctx, tokenIdentifier, { startDate: args.after, endDate: args.before }),
      legacyTimelineQuery(ctx, tokenIdentifier, { exact: args.date, startDate: args.after, endDate: args.before }).collect(),
    ]);
    tasks = dedupeTasks([...deadlineTasks, ...legacyScheduledTasks]);
  } else if (args.status === "completed" && args.date) {
    // One deadline, then keep the completed rows. The open completedAt range
    // is the history screen. A progress count for today does not need it.
    const [deadlineTasks, legacyCompletedTasks] = await Promise.all([
      listTasksByExactDeadline(ctx, tokenIdentifier, args.date),
      listTasksByLegacyStatus(ctx, tokenIdentifier, "completed"),
    ]);
    tasks = dedupeTasks([...deadlineTasks, ...legacyCompletedTasks]);
  } else if (args.status === "completed") {
    const [completedTasks, legacyCompletedTasks] = await Promise.all([
      listTasksByCompletedAtRange(ctx, tokenIdentifier),
      listTasksByLegacyStatus(ctx, tokenIdentifier, "completed"),
    ]);
    tasks = dedupeTasks([...completedTasks, ...legacyCompletedTasks]);
  } else if (args.status === "cancelled") {
    const [cancelledTasks, legacyCancelledTasks] = await Promise.all([
      listTasksByCancelledAtRange(ctx, tokenIdentifier),
      listTasksByLegacyStatus(ctx, tokenIdentifier, "cancelled"),
    ]);
    tasks = dedupeTasks([...cancelledTasks, ...legacyCancelledTasks]);
  } else if (args.date) {
    const [deadlineTasks, legacyScheduledTasks] = await Promise.all([
      listTasksByExactDeadline(ctx, tokenIdentifier, args.date),
      listTasksByLegacyStatus(ctx, tokenIdentifier, "scheduled"),
    ]);
    tasks = dedupeTasks([...deadlineTasks, ...legacyScheduledTasks]);
  } else {
    tasks = await listOwnedTasks(ctx, tokenIdentifier);
  }

  const visible = tasks
    .filter((task) => {
      const state = getTaskState(task);
      if (args.status === "active" ? !isInboxTask(task) && !isTimelineTask(task) : args.status && state !== args.status) return false;
      const deadline = getTaskDeadline(task);
      if (args.before && (!deadline || deadline >= args.before)) return false;
      if (args.after && (!deadline || deadline <= args.after)) return false;
      if (args.date && getTaskDeadline(task) !== args.date) return false;
      if (!args.status && state === "cancelled") return false;
      return true;
    })
    .map(toCanonicalTaskShape);

  if (args.status === "completed") {
    visible.sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
    return visible;
  }

  visible.sort(
    (a, b) =>
      (a.deadline ?? "").localeCompare(b.deadline ?? "") ||
      getPriorityRank(a.priority) - getPriorityRank(b.priority) ||
      a.position - b.position
  );
  return visible;
}

// HTTP pagination is cursor-based and bounded by scanned rows/bytes. A page
// may be empty after lifecycle/date filtering; callers must follow its cursor.
export async function listTasksPageForOwner(
  ctx: QueryCtx, owner: string, args: ListTasksArgs,
  paginationOpts: PaginationOptions
) {
  const options = { ...paginationOpts, numItems: Math.min(100, Math.max(1, paginationOpts.numItems)),
    maximumRowsRead: 100, maximumBytesRead: 256 * 1024 };
  const historical = args.status === "completed" || args.status === "cancelled";
  const selectedActive = args.status === "scheduled" || args.status === "active" && Boolean(args.date || args.before || args.after);
  let result;
  if (historical || selectedActive) {
    // Preserve legacy status-only history without scanning the entire owner table.
    // Each request executes one bounded paginate; canonical and legacy phases
    // are disjoint, so no row is duplicated or silently lost at the boundary.
    let phase: "canonical" | "legacy" = "canonical"; let cursor: string | null = null;
    if (options.cursor !== null) {
      const parsed: unknown = JSON.parse(options.cursor);
      if (!parsed || typeof parsed !== "object" || !("phase" in parsed) ||
        !("cursor" in parsed) || !["canonical", "legacy"].includes(String(parsed.phase)) ||
        !(parsed.cursor === null || typeof parsed.cursor === "string")) throw new Error("Invalid history cursor");
      phase = parsed.phase as "canonical" | "legacy"; cursor = parsed.cursor;
    }
    const completed = args.status === "completed";
    const source = selectedActive
      ? ctx.db.query("tasks").withIndex(phase === "legacy" ? "by_owner_active_legacy_date" : "by_owner_active_deadline", q => {
          const active = q.eq("ownerTokenIdentifier", owner).eq("completedAt", undefined).eq("cancelledAt", undefined);
          if (phase === "legacy") {
            const legacy = active.eq("deadline", undefined);
            if (args.date) return legacy.eq("scheduledDate", args.date);
            const lower = args.after ? legacy.gt("scheduledDate", args.after) : legacy.gte("scheduledDate", "");
            return args.before ? lower.lt("scheduledDate", args.before) : lower.lte("scheduledDate", "\uffff");
          }
          if (args.date) return active.eq("deadline", args.date);
          const lower = args.after ? active.gt("deadline", args.after) : active.gte("deadline", "");
          return args.before ? lower.lt("deadline", args.before) : lower.lte("deadline", "\uffff");
        })
      : phase === "legacy"
      ? completed ? ctx.db.query("tasks").withIndex("by_owner_legacy_completed", q =>
          q.eq("ownerTokenIdentifier", owner).eq("status", "completed").eq("completedAt", undefined))
        : ctx.db.query("tasks").withIndex("by_owner_legacy_cancelled", q =>
          q.eq("ownerTokenIdentifier", owner).eq("status", "cancelled").eq("cancelledAt", undefined))
      : completed ? ctx.db.query("tasks").withIndex("by_owner_completed_at", (q) =>
          q.eq("ownerTokenIdentifier", owner).gte("completedAt", 0)).order("desc")
        : ctx.db.query("tasks").withIndex("by_owner_cancelled_at", (q) =>
          q.eq("ownerTokenIdentifier", owner).gte("cancelledAt", 0)).order("desc");
    const scanned = await source.paginate({ ...options, cursor });
    result = { page: phase === "legacy" && historical ? scanned.page.filter((task) =>
      (completed ? task.completedAt : task.cancelledAt) === undefined) : scanned.page,
      isDone: phase === "legacy" && scanned.isDone,
      continueCursor: JSON.stringify({ phase: phase === "canonical" && scanned.isDone ? "legacy" : phase,
        cursor: scanned.isDone ? null : scanned.continueCursor }) };
  } else {
    const activeOnly = ["active", "inbox", "scheduled"].includes(args.status ?? "");
    const source = activeOnly ? activeTaskQuery(ctx, owner) : ctx.db.query("tasks")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", owner));
    result = await source.paginate(options);
  }
  return { ...result, page: result.page.filter((task) => {
    const state = getTaskState(task); const deadline = getTaskDeadline(task);
    if (args.status === "active" ? state !== "inbox" && state !== "scheduled" : args.status && state !== args.status) return false;
    if (!args.status && state === "cancelled") return false;
    if (args.date && deadline !== args.date) return false;
    if (args.before && (!deadline || deadline >= args.before)) return false;
    if (args.after && (!deadline || deadline <= args.after)) return false;
    return true;
  }).map(toCanonicalTaskShape) };
}

export async function listBoardTasksForOwner(ctx: TaskCtx, tokenIdentifier: string) {
    const [inboxCandidates, deadlineTasks] = await Promise.all([
      listActiveTasksByDeadline(ctx, tokenIdentifier, { inbox: true }),
      listActiveTasksByDeadline(ctx, tokenIdentifier),
    ]);

    return dedupeTasks([
      ...inboxCandidates.filter(isInboxTask),
      ...deadlineTasks.filter(isTimelineTask),
      ...inboxCandidates.filter(
        (task) => task.deadline === undefined && isTimelineTask(task)
      ),
    ])
      .filter((task) => isInboxTask(task) || isTimelineTask(task))
      .map(toCanonicalTaskShape);
}
export const listBoardTasks = query({args: {}, handler: async ctx =>
  listBoardTasksForOwner(ctx, await requireTokenIdentifier(ctx))});

export const listTodayCompletedTasks = query({
  args: {
    dayStartMs: v.number(),
    dayEndMs: v.number(),
  },
  handler: async (ctx, { dayStartMs, dayEndMs }) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    return listTodayCompletedTasksForOwner(ctx, tokenIdentifier, dayStartMs, dayEndMs);
  },
});

export async function listTodayCompletedTasksForOwner(ctx: TaskCtx, tokenIdentifier: string, dayStartMs: number, dayEndMs: number) {
    const [completedTasks, legacyCompletedTasks] = await Promise.all([
      listTasksByCompletedAtRange(ctx, tokenIdentifier, {
        startMs: dayStartMs,
        endMs: dayEndMs,
      }),
      listTasksByLegacyStatus(ctx, tokenIdentifier, "completed"),
    ]);

    return dedupeTasks([
      ...completedTasks.filter(isCompletedTask),
      ...legacyCompletedTasks.filter(
        (task) =>
          task.completedAt === undefined &&
          isCompletedTask(task) &&
          (getTaskCompletedAt(task) ?? -1) >= dayStartMs &&
          (getTaskCompletedAt(task) ?? -1) < dayEndMs
      ),
    ])
      .filter((task) => {
        const completedAt = getTaskCompletedAt(task);
        if (!isCompletedTask(task) || completedAt === undefined) return false;
        return completedAt >= dayStartMs && completedAt < dayEndMs;
      })
      .map(toCanonicalTaskShape);
}

export const addTask = mutation({
  args: {
    idempotencyKey: v.optional(v.string()),
    title: v.string(),
    description: v.optional(v.string()),
    deadline: v.optional(v.string()),
    time: v.optional(v.string()),
    source: v.optional(
      v.union(
        v.literal("manual"),
        v.literal("ai-agent"),
        v.literal("gmail"),
        v.literal("gcal")
      )
    ),
    estimatedMinutes: v.optional(v.number()),
    tags: v.optional(v.array(v.string())),
    priority: v.optional(v.union(v.literal("p1"), v.literal("p2"), v.literal("p3"))),
    imageUploadId: v.optional(v.string()),
    imageUploadIds: v.optional(v.array(v.string())),
    imageInputs: v.optional(
      v.array(v.object({ uploadId: v.string(), caption: v.optional(v.string()) }))
    ),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const { idempotencyKey, ...request } = args;
    return (await runIdempotentMutation(ctx, {
      ownerTokenIdentifier: tokenIdentifier,
      idempotencyKey,
      operation: "tasks.add",
      request,
      execute: () => addTaskForOwner(ctx, tokenIdentifier, request),
    })).result;
  },
});

const bulkTaskInputValidator = v.object({
  title: v.string(),
  description: v.optional(v.string()),
  deadline: v.optional(v.string()),
  priority: v.optional(v.union(v.literal("p1"), v.literal("p2"), v.literal("p3"))),
  goalClientId: v.optional(v.string()),
});

export const bulkCreateTasks = mutation({
  args: {
    idempotencyKey: v.string(),
    tasks: v.array(bulkTaskInputValidator),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    if (args.tasks.length < 1 || args.tasks.length > 100) {
      throw new Error("Bulk task creation requires between 1 and 100 tasks");
    }
    return (
      await runIdempotentMutation(ctx, {
        ownerTokenIdentifier: tokenIdentifier,
        idempotencyKey: args.idempotencyKey,
        operation: "tasks.bulkCreate",
        request: args.tasks,
        execute: async () => {
          const goalIds = new Set(args.tasks.flatMap((task) => task.goalClientId ? [task.goalClientId] : []));
          for (const goalClientId of goalIds) {
            const goal = await ctx.db
              .query("goals")
              .withIndex("by_owner_client_id", (q) =>
                q.eq("ownerTokenIdentifier", tokenIdentifier).eq("clientId", goalClientId)
              )
              .first();
            if (!goal) throw new Error("A selected goal no longer exists");
          }

          const taskIds: Id<"tasks">[] = [];
          for (const task of args.tasks) {
            const taskId = await addTaskForOwner(ctx, tokenIdentifier, {
              title: task.title,
              description: task.description,
              deadline: task.deadline,
              priority: task.priority,
              source: "manual",
            });
            taskIds.push(taskId);
            if (task.goalClientId) {
              await ctx.db.insert("goalLinks", {
                taskId: String(taskId),
                goalClientId: task.goalClientId,
                ownerTokenIdentifier: tokenIdentifier,
              });
            }
          }
          return { taskIds };
        },
      })
    ).result;
  },
});

export const undoBulkCreateTasks = mutation({
  args: { taskIds: v.array(v.id("tasks")) },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    if (args.taskIds.length > 100) throw new Error("Too many tasks to undo");
    for (const taskId of args.taskIds) {
      const task = await ctx.db.get(taskId);
      if (task && task.ownerTokenIdentifier !== tokenIdentifier) throw new Error("Task not found");
    }
    let removed = 0;
    for (const taskId of args.taskIds) {
      const link = await ctx.db
        .query("goalLinks")
        .withIndex("by_owner_task", (q) =>
          q.eq("ownerTokenIdentifier", tokenIdentifier).eq("taskId", String(taskId))
        )
        .first();
      if (link) await ctx.db.delete(link._id);
      const task = await ctx.db.get(taskId);
      if (task) {
        await ctx.db.delete(taskId);
        removed += 1;
      }
    }
    return { removed };
  },
});

export async function addTaskForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string,
  args: AddTaskArgs
) {
  const imageInputs = [
    ...(args.imageInputs ?? []),
    ...(args.imageUploadIds ?? []).map((uploadId) => ({ uploadId })),
    ...(args.imageUploadId ? [{ uploadId: args.imageUploadId }] : []),
  ];
  const imageUploadIds = imageInputs.map((image) => image.uploadId);
  if (new Set(imageUploadIds).size !== imageUploadIds.length) {
    throw new Error("duplicate_task_image");
  }
  if (imageUploadIds.length > 5) {
    throw new Error("Task image collection is full");
  }

  if (imageUploadIds[0]) {
    const existingTaskId = await getClaimedTaskForUpload(
      ctx,
      tokenIdentifier,
      imageUploadIds[0]
    );
    if (existingTaskId) return existingTaskId;
  }
  const deadline = args.deadline;
  const time = deadline ? args.time : undefined;
  const position = await getNextPositionForLane(ctx, tokenIdentifier, deadline);
  const now = Date.now();

  const taskId = await ctx.db.insert("tasks", {
    title: args.title,
    description: args.description,
    deadline,
    time,
    scheduledAt: now,
    completedAt: undefined,
    position,
    source: args.source || "manual",
    estimatedMinutes: args.estimatedMinutes,
    tags: args.tags,
    priority: args.priority,
    createdBy: tokenIdentifier,
    ownerTokenIdentifier: tokenIdentifier,
    createdAt: now,
    updatedAt: now,
    cancelledAt: undefined,
  });
  if (imageUploadIds.length) {
    await claimStagedImagesForTask(ctx, tokenIdentifier, taskId, imageInputs);
  }
  return taskId;
}

export const moveTask = mutation({
  args: {
    taskId: v.id("tasks"),
    targetDate: v.string(),
    position: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    await moveTaskForOwner(ctx, tokenIdentifier, args);
  },
});

export async function moveTaskForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string,
  args: MoveTaskArgs
) {
  const task = await getOwnedTask(ctx, args.taskId, tokenIdentifier);

  if (isCancelledTask(task)) {
    throw new Error("Task is cancelled");
  }
  if (isCompletedTask(task)) {
    throw new Error("Task is completed");
  }

  const newPosition =
    args.position ??
    (await getNextPositionForLane(ctx, tokenIdentifier, args.targetDate));

  await ctx.db.patch(args.taskId, {
    deadline: args.targetDate,
    position: newPosition,
    updatedAt: Date.now(),
  });
}

export const rescheduleTasks = mutation({
  args: {
    updates: v.array(
      v.object({ taskId: v.id("tasks"), deadline: v.string() })
    ),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const positionByDate = new Map<string, number>();
    const changed: Id<"tasks">[] = [];

    for (const { taskId, deadline } of args.updates) {
      let task;
      try {
        task = await getOwnedTask(ctx, taskId, tokenIdentifier);
      } catch {
        continue;
      }
      if (isCompletedTask(task) || isCancelledTask(task)) continue;

      const target = deadline;
      if (getTaskDeadline(task) === target) {
        continue;
      }

      let position = positionByDate.get(target);
      if (position === undefined) {
        position = await getNextPositionForLane(ctx, tokenIdentifier, target);
      }

      await ctx.db.patch(taskId, {
        deadline: target,
        position,
        updatedAt: Date.now(),
      });
      positionByDate.set(target, position + 1);
      changed.push(taskId);
    }

    return { changed };
  },
});

export const reorderTasks = mutation({
  args: {
    date: v.string(),
    taskIds: v.array(v.id("tasks")),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);

    for (const [position, taskId] of args.taskIds.entries()) {
      const task = await getOwnedTask(ctx, taskId, tokenIdentifier);
      if (getTaskDeadline(task) !== args.date || isCompletedTask(task) || isCancelledTask(task)) {
        throw new Error(`Task ${taskId} does not belong to date ${args.date}`);
      }
      await ctx.db.patch(taskId, {
        position,
        updatedAt: Date.now(),
      });
    }
  },
});

export const shiftScheduledTaskPosition = mutation({
  args: {
    taskId: v.id("tasks"),
    direction: v.union(v.literal("up"), v.literal("down")),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const task = await getOwnedTask(ctx, args.taskId, tokenIdentifier);
    const deadline = getTaskDeadline(task);

    if (!deadline || isCompletedTask(task) || isCancelledTask(task)) {
      throw new Error("Task is not scheduled");
    }

    const tasksForDate = (await listOwnedTasks(ctx, tokenIdentifier))
      .filter(
        (candidate) =>
          !isCompletedTask(candidate) &&
          !isCancelledTask(candidate) &&
          getTaskDeadline(candidate) === deadline
      )
      .sort(
        (a, b) =>
          getPriorityRank(a.priority) - getPriorityRank(b.priority) ||
          a.position - b.position
      );

    const currentIndex = tasksForDate.findIndex((candidate) => candidate._id === task._id);
    if (currentIndex === -1) {
      throw new Error("Task is not in its scheduled lane");
    }

    const targetIndex = args.direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= tasksForDate.length) {
      return;
    }

    const currentTask = tasksForDate[currentIndex];
    const targetTask = tasksForDate[targetIndex];
    const now = Date.now();

    await ctx.db.patch(currentTask._id, {
      position: targetTask.position,
      updatedAt: now,
    });
    await ctx.db.patch(targetTask._id, {
      position: currentTask.position,
      updatedAt: now,
    });
  },
});

export const reorderInboxTasks = mutation({
  args: {
    taskIds: v.array(v.id("tasks")),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);

    for (const [position, taskId] of args.taskIds.entries()) {
      const task = await getOwnedTask(ctx, taskId, tokenIdentifier);
      if (!isInboxTask(task)) {
        throw new Error(`Task ${taskId} does not belong to inbox`);
      }
      await ctx.db.patch(taskId, {
        position,
        updatedAt: Date.now(),
      });
    }
  },
});

export const completeTask = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    await completeTaskForOwner(ctx, tokenIdentifier, args.taskId);
  },
});

export async function completeTaskForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string,
  taskId: Id<"tasks">
) {
  const task = await getOwnedTask(ctx, taskId, tokenIdentifier);
  if (isCancelledTask(task)) {
    throw new Error("Task is cancelled");
  }
  await markOpenTaskCompleted(ctx, task);
}

async function markOpenTaskCompleted(ctx: MutationCtx, task: Doc<"tasks">) {
  if (isCompletedTask(task)) {
    return;
  }
  const now = Date.now();
  await ctx.db.patch(task._id, {
    completedAt: now,
    updatedAt: now,
  });
}

/**
 * completeTask for the Android home-screen widget. Production deployments
 * redact thrown messages, so the widget could not tell "task gone" from a
 * transient failure; this answers with a status instead of throwing. Same
 * reads and write as completeTask.
 */
export const completeTaskFromWidget = mutation({
  args: { taskId: v.string() },
  returns: v.union(
    v.literal("done"),
    v.literal("not_found"),
    v.literal("cancelled"),
    v.literal("unauthenticated")
  ),
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return "unauthenticated" as const;
    // The widget treats an owner without cloud access as signed out.
    if (cloudAccessEnforced() && !(await ownerHasCloudAccess(ctx, identity.tokenIdentifier))) {
      return "unauthenticated" as const;
    }
    const taskId = ctx.db.normalizeId("tasks", args.taskId);
    const task = taskId ? await ctx.db.get(taskId) : null;
    if (!task || task.ownerTokenIdentifier !== identity.tokenIdentifier) return "not_found" as const;
    if (isCancelledTask(task)) return "cancelled" as const;
    await markOpenTaskCompleted(ctx, task);
    return "done" as const;
  },
});

export const reopenTask = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    await reopenTaskForOwner(ctx, tokenIdentifier, args.taskId);
  },
});

export async function reopenTaskForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string,
  taskId: Id<"tasks">
) {
  const task = await getOwnedTask(ctx, taskId, tokenIdentifier);
  if (!isCompletedTask(task)) {
    throw new Error("Task is not completed");
  }

  const deadline = getTaskDeadline(task);
  const updates: {
    completedAt: undefined;
    status?: LegacyTaskStatus;
    position?: number;
    updatedAt: number;
  } = {
    completedAt: undefined,
    updatedAt: Date.now(),
  };
  // Clearing only the timestamp leaves status-only imported completions done.
  if (task.status === "completed") updates.status = deadline ? "scheduled" : "inbox";

  if (!deadline) {
    updates.position = await getNextPositionForLane(ctx, tokenIdentifier, undefined);
  }

  await ctx.db.patch(taskId, updates);
}

export const unscheduleTask = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    await unscheduleTaskForOwner(ctx, tokenIdentifier, args.taskId);
  },
});

export async function unscheduleTaskForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string,
  taskId: Id<"tasks">
) {
  const task = await getOwnedTask(ctx, taskId, tokenIdentifier);
  if (!isTimelineTask(task)) {
    throw new Error("Task is not scheduled");
  }

  const position = await getNextPositionForLane(ctx, tokenIdentifier, undefined);

  await ctx.db.patch(taskId, {
    deadline: undefined,
    position,
    updatedAt: Date.now(),
  });
}

export const migrateNativeTasksToDeadlineModel = mutation({
  args: {},
  handler: async (ctx) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    return await migrateNativeTasksForOwner(ctx, tokenIdentifier);
  },
});

export const migrateAllNativeTasksToDeadlineModel = internalMutation({
  args: {},
  handler: async (ctx) => {
    return migrateNativeTaskRows(ctx, await ctx.db.query("tasks").collect());
  },
});

export const updateTask = mutation({
  args: {
    taskId: v.id("tasks"),
    title: v.optional(v.string()),
    description: v.optional(v.union(v.string(), v.null())),
    // null clears the field. Clients cannot send `undefined` through Convex —
    // optional undefined args are stripped before the handler runs.
    deadline: v.optional(v.union(v.string(), v.null())),
    time: v.optional(v.union(v.string(), v.null())),
    estimatedMinutes: v.optional(v.number()),
    tags: v.optional(v.array(v.string())),
    priority: v.optional(v.union(v.literal("p1"), v.literal("p2"), v.literal("p3"), v.null())),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const patch: Parameters<typeof updateTaskForOwner>[2] = {
      taskId: args.taskId,
    };
    if (Object.prototype.hasOwnProperty.call(args, "title")) {
      patch.title = args.title;
    }
    if (Object.prototype.hasOwnProperty.call(args, "description")) {
      patch.description = args.description ?? undefined;
    }
    if (Object.prototype.hasOwnProperty.call(args, "deadline")) {
      patch.deadline = args.deadline ?? undefined;
      if (
        args.deadline === null &&
        !Object.prototype.hasOwnProperty.call(args, "time")
      ) {
        patch.time = undefined;
      }
    }
    if (Object.prototype.hasOwnProperty.call(args, "time")) {
      patch.time = args.time ?? undefined;
    }
    if (Object.prototype.hasOwnProperty.call(args, "estimatedMinutes")) {
      patch.estimatedMinutes = args.estimatedMinutes;
    }
    if (Object.prototype.hasOwnProperty.call(args, "tags")) {
      patch.tags = args.tags;
    }
    if (Object.prototype.hasOwnProperty.call(args, "priority")) {
      patch.priority = args.priority ?? undefined;
    }
    await updateTaskForOwner(ctx, tokenIdentifier, patch);
  },
});

export async function updateTaskForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string,
  args: {
    taskId: Id<"tasks">;
    title?: string;
    description?: string | undefined;
    deadline?: string | undefined;
    time?: string | undefined;
    estimatedMinutes?: number | undefined;
    tags?: string[] | undefined;
    priority?: "p1" | "p2" | "p3" | undefined;
  }
) {
  const task = await getOwnedTask(ctx, args.taskId, tokenIdentifier);

  const updates: Partial<{
    title: string;
    description: string | undefined;
    deadline: string | undefined;
    time: string | undefined;
    estimatedMinutes: number | undefined;
    tags: string[] | undefined;
    priority: "p1" | "p2" | "p3" | undefined;
    position: number;
    updatedAt: number;
  }> = {};

  if (Object.prototype.hasOwnProperty.call(args, "title")) {
    updates.title = args.title;
  }
  if (Object.prototype.hasOwnProperty.call(args, "description")) {
    updates.description = args.description;
  }
  if (Object.prototype.hasOwnProperty.call(args, "estimatedMinutes")) {
    updates.estimatedMinutes = args.estimatedMinutes;
  }
  if (Object.prototype.hasOwnProperty.call(args, "tags")) {
    updates.tags = args.tags;
  }
  if (Object.prototype.hasOwnProperty.call(args, "priority")) {
    updates.priority = args.priority;
  }

  const deadlineProvided = Object.prototype.hasOwnProperty.call(args, "deadline");
  if (deadlineProvided) {
    const previousDeadline = getTaskDeadline(task);
    const nextDeadline = args.deadline;
    updates.deadline = nextDeadline;
    // Time is only valid when a deadline is present; clear it when deadline is removed.
    updates.time = nextDeadline ? args.time : undefined;

    if (!isCompletedTask(task) && !isCancelledTask(task)) {
      if (nextDeadline) {
        const staysInSameSlot = previousDeadline === nextDeadline;
        updates.position = staysInSameSlot
          ? task.position
          : await getNextPositionForLane(ctx, tokenIdentifier, nextDeadline);
      } else if (previousDeadline) {
        updates.position = await getNextPositionForLane(ctx, tokenIdentifier, undefined);
      }
    }
  } else if (Object.prototype.hasOwnProperty.call(args, "time")) {
    // Time updated independently (deadline unchanged).
    updates.time = args.time;
  }

  await ctx.db.patch(args.taskId, {
    ...updates,
    updatedAt: Date.now(),
  });
}

export const deleteTask = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const task = await getOwnedTask(ctx, args.taskId, tokenIdentifier);
    if (isCancelledTask(task)) return;
    const cancelledAt = Date.now();
    await ctx.db.patch(args.taskId, {
      cancelledAt,
      updatedAt: cancelledAt,
    });
  },
});

export const softDeleteTask = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const task = await getOwnedTask(ctx, args.taskId, tokenIdentifier);
    if (isCancelledTask(task)) return;
    const cancelledAt = Date.now();
    await ctx.db.patch(args.taskId, {
      cancelledAt,
      updatedAt: cancelledAt,
    });
  },
});

/** Recoverably remove an Inbox selection as one all-or-nothing operation. */
export const bulkSoftDeleteInboxTasks = mutation({
  args: { taskIds: v.array(v.id("tasks")) },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const seen = new Set<string>();
    const tasks: Doc<"tasks">[] = [];

    for (const taskId of args.taskIds) {
      if (seen.has(String(taskId))) throw new Error("Duplicate task in Inbox deletion batch");
      seen.add(String(taskId));

      const task = await getOwnedTask(ctx, taskId, tokenIdentifier);
      if (!isInboxTask(task)) throw new Error("Task is not in Inbox");
      tasks.push(task);
    }

    const cancelledAt = Date.now();
    for (const task of tasks) {
      await ctx.db.patch(task._id, {
        cancelledAt,
        completedAt: undefined,
        updatedAt: cancelledAt,
      });
    }
  },
});

/** Restore a deleted Inbox batch at the end of each priority section. */
export const restoreInboxTasks = mutation({
  args: { taskIds: v.array(v.id("tasks")) },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const seen = new Set<string>();
    const tasks: Doc<"tasks">[] = [];

    for (const taskId of args.taskIds) {
      if (seen.has(String(taskId))) throw new Error("Duplicate task in Inbox restore batch");
      seen.add(String(taskId));

      const task = await getOwnedTask(ctx, taskId, tokenIdentifier);
      if (!isCancelledTask(task) || getTaskDeadline(task)) {
        throw new Error("Task is not pending Inbox restoration");
      }
      assertTaskRecoveryWindow(task);
      tasks.push(task);
    }

    await restoreTasksAtOriginalPositions(ctx, tokenIdentifier, tasks);
  },
});

export const restoreTask = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const task = await getOwnedTask(ctx, args.taskId, tokenIdentifier);
    if (!isCancelledTask(task)) {
      throw new Error("Task is not pending deletion");
    }
    assertTaskRecoveryWindow(task);
    await restoreTasksAtOriginalPositions(ctx, tokenIdentifier, [task]);
  },
});

const PURGE_GRACE_MS = 30 * 60 * 1000;

function assertTaskRecoveryWindow(task: Doc<"tasks">) {
  const cancelledAt = getTaskCancelledAt(task);
  if (cancelledAt === undefined || Date.now() - cancelledAt >= PURGE_GRACE_MS) {
    throw new Error("Task recovery window expired");
  }
}

export const purgeExpiredCancelledTasks = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const cutoff = now - PURGE_GRACE_MS;
    const [cancelledAtTasks, legacyCancelledTasks] = await Promise.all([
      ctx.db
        .query("tasks")
        .withIndex("by_cancelled_at", (q) =>
          q.gte("cancelledAt", 0).lt("cancelledAt", cutoff)
        )
        .take(51),
      ctx.db
        .query("tasks")
        .withIndex("by_status", (q) => q.eq("status", "cancelled"))
        .filter((q) => q.or(
          q.lt(q.field("cancelledAt"), cutoff),
          q.and(
            q.eq(q.field("cancelledAt"), undefined),
            q.lt(q.field("updatedAt"), cutoff)
          )
        ))
        .take(51),
    ]);

    const expiredRemovedImages = await ctx.db
      .query("taskImages")
      .withIndex("by_recoverable_until", (q) => q.gte("recoverableUntil", 0).lt("recoverableUntil", now))
      .take(50);
    let purged = 0;
    let cleanupWorkFound = false;
    let purgeContinuationNeeded = cancelledAtTasks.length > 50 || legacyCancelledTasks.length > 50;
    for (const task of dedupeTasks([
      ...cancelledAtTasks.slice(0, 50),
      ...legacyCancelledTasks.slice(0, 50),
    ])) {
      const cancelledAt = getTaskCancelledAt(task);
      if (cancelledAt === undefined || cancelledAt >= cutoff) continue;
      const taskImages = await ctx.db
        .query("taskImages")
        .withIndex("by_task_position", (q) => q.eq("taskId", task._id))
        .take(51);
      const hasMoreTaskImages = taskImages.length > 50;
      for (const image of taskImages.slice(0, 50)) {
        if (!image.uploadRecordId) {
          await ctx.db.delete(image._id);
          continue;
        }
        const upload = await ctx.db.get(image.uploadRecordId);
        if (upload) {
          await ensureTaskImageCleanupTombstone(ctx, {
            ownerTokenIdentifier: task.ownerTokenIdentifier ?? task.createdBy,
            taskId: task._id,
            taskImageId: image._id,
            upload,
          }, Date.now());
          cleanupWorkFound = true;
          await ctx.db.delete(image._id);
        } else {
          await ctx.db.delete(image._id);
        }
      }
      if (hasMoreTaskImages) {
        purgeContinuationNeeded = true;
        continue;
      }
      await ctx.db.delete(task._id);
      purged += 1;
    }

    for (const image of expiredRemovedImages) {
      if (image.removedAt === undefined || image.recoverableUntil === undefined) continue;
      const task = await ctx.db.get(image.taskId);
      if (!image.uploadRecordId) {
        await ctx.db.delete(image._id);
        continue;
      }
      const upload = await ctx.db.get(image.uploadRecordId);
      if (!upload) {
        await ctx.db.delete(image._id);
        continue;
      }
      await ensureTaskImageCleanupTombstone(ctx, {
        ownerTokenIdentifier: task?.ownerTokenIdentifier ?? upload.ownerTokenIdentifier,
        taskId: image.taskId,
        taskImageId: image._id,
        upload,
      }, Date.now());
      cleanupWorkFound = true;
    }
    if (cleanupWorkFound) {
      await ctx.scheduler.runAfter(0, internal.taskImageActions.reconcileCleanup, {});
    }
    if (purgeContinuationNeeded) {
      await ctx.scheduler.runAfter(0, internal.tasks.purgeExpiredCancelledTasks, {});
    }
    return { purged };
  },
});

export const bulkReschedule = mutation({
  args: {
    taskIds: v.array(v.id("tasks")),
    targetDate: v.string(),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    let nextPosition = await getNextPositionForLane(
      ctx,
      tokenIdentifier,
      args.targetDate
    );
    const skippedTaskIds: Id<"tasks">[] = [];

    for (const taskId of args.taskIds) {
      const task = await ctx.db.get(taskId);
      if (!task || task.ownerTokenIdentifier !== tokenIdentifier) {
        skippedTaskIds.push(taskId);
        continue;
      }
      if (!isInboxTask(task) && !isTimelineTask(task)) {
        skippedTaskIds.push(taskId);
        continue;
      }

      await ctx.db.patch(taskId, {
        deadline: args.targetDate,
        position: nextPosition,
        updatedAt: Date.now(),
      });
      nextPosition += 1;
    }

    return {
      movedCount: args.taskIds.length - skippedTaskIds.length,
      skippedTaskIds,
    };
  },
});

export const getTimeline = query({
  args: {
    startDate: v.optional(v.string()),
    endDate: v.string(),
  },
  handler: async (ctx, args) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    return getTimelineForOwner(ctx, tokenIdentifier, args);
  },
});

export async function getTimelineForOwner(
  ctx: QueryCtx,
  tokenIdentifier: string,
  args: { startDate?: string; endDate: string }
) {
  const [deadlineTasks, legacyScheduledTasks] = await Promise.all([
    listActiveTasksByDeadline(ctx, tokenIdentifier, {
      startDate: args.startDate,
      endDate: args.endDate,
    }),
    legacyTimelineQuery(ctx, tokenIdentifier, args).collect(),
  ]);

  const tasks = dedupeTasks([
    ...deadlineTasks.filter(isTimelineTask),
    ...legacyScheduledTasks.filter((task) => {
      const deadline = getTaskDeadline(task);
      if (task.deadline !== undefined || !isTimelineTask(task) || !deadline) return false;
      if (args.startDate && deadline < args.startDate) return false;
      return deadline <= args.endDate;
    }),
  ]).map(toCanonicalTaskShape);

  const grouped: Record<string, typeof tasks> = {};
  for (const task of tasks) {
    const date = task.deadline;
    if (!date) continue;
    if (!grouped[date]) grouped[date] = [];
    grouped[date].push(task);
  }

  for (const date of Object.keys(grouped)) {
    grouped[date].sort((a, b) => a.position - b.position);
  }

  return grouped;
}

export const getTaskCounts = query({
  args: {},
  handler: async (ctx) => {
    const tokenIdentifier = await requireTokenIdentifier(ctx);
    const [
      inboxCandidates,
      deadlineTasks,
      completedTasks,
      legacyCompletedTasks,
    ] = await Promise.all([
      listActiveTasksByDeadline(ctx, tokenIdentifier, { inbox: true }),
      listActiveTasksByDeadline(ctx, tokenIdentifier),
      listTasksByCompletedAtRange(ctx, tokenIdentifier),
      listTasksByLegacyStatus(ctx, tokenIdentifier, "completed"),
    ]);

    return {
      inboxCount: inboxCandidates.filter(isInboxTask).length,
      timelineCount: dedupeTasks([
        ...deadlineTasks.filter(isTimelineTask),
        ...inboxCandidates.filter(
          (task) => task.deadline === undefined && isTimelineTask(task)
        ),
      ]).length,
      completedCount: dedupeTasks([
        ...completedTasks.filter(isCompletedTask),
        ...legacyCompletedTasks.filter(
          (task) => task.completedAt === undefined && isCompletedTask(task)
        ),
      ]).length,
    };
  },
});
