import { makeFunctionReference } from "convex/server";
import type { Infer } from "convex/values";
import type { Doc } from "../../../../../convex/_generated/dataModel";
import type { importedGoal, importedGoalLink, importedTask } from "../../../../../convex/localImport";
import type { LocalOverride } from "./localRuntime";

export type ImportedGoal = Infer<typeof importedGoal>;
export type ImportedTask = Infer<typeof importedTask>;
export type ImportedGoalLink = Infer<typeof importedGoalLink>;

/** Everything a local workspace uploads when it moves to the cloud. */
export type LocalWorkspaceExport = {
  goals: ImportedGoal[];
  tasks: ImportedTask[];
  goalLinks: ImportedGoalLink[];
  /** Ready images in display order. They move after cutover, through the
   *  cloud image pipeline (imageMove.ts), not in the import batches. */
  images: LocalImageExport[];
};

export type LocalImageExport = { taskLocalId: string; taskImageId: string; caption?: string };

export const exportLocalWorkspaceRef = makeFunctionReference<"query", Record<string, never>, LocalWorkspaceExport>(
  "localUpload:exportWorkspace",
);

function goalForUpload(goal: Doc<"goals">): ImportedGoal {
  return {
    clientId: goal.clientId,
    text: goal.text,
    description: goal.description,
    deadline: goal.deadline,
    priority: goal.priority,
    completedAt: goal.completedAt,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
  };
}

function taskForUpload(task: Doc<"tasks">): ImportedTask | null {
  // Deleted tasks wait out their undo window locally; they do not move.
  if (task.cancelledAt !== undefined || task.status === "cancelled") return null;
  return {
    localId: String(task._id),
    title: task.title,
    description: task.description,
    type: task.type,
    scheduledDate: task.scheduledDate,
    deadline: task.deadline,
    scheduledAt: task.scheduledAt,
    time: task.time,
    completedAt: task.completedAt,
    position: task.position,
    status: task.status,
    source: task.source,
    estimatedMinutes: task.estimatedMinutes,
    tags: task.tags,
    priority: task.priority,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

/** Drops absent optional fields: Convex rejects `undefined` in arguments. */
function defined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/**
 * Reads the workspace in upload order. Runs on the device only, in one read
 * transaction, so the export is a consistent snapshot. The Google ledger,
 * review queue and other device bookkeeping stay behind: the cloud starts
 * those fresh once Google is linked there.
 */
const exportWorkspace: LocalOverride = {
  kind: "query",
  handler: async (ctx) => {
    const db = ctx.db;
    if (!db) throw new Error("exportWorkspace runs as a query");
    const owner = (await ctx.auth.getUserIdentity()).tokenIdentifier;
    const goals = (await db
      .query("goals")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", owner))
      .collect()) as unknown as Array<Doc<"goals">>;
    const tasks = (await db
      .query("tasks")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", owner))
      .collect()) as unknown as Array<Doc<"tasks">>;
    const links = (await db
      .query("goalLinks")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", owner))
      .collect()) as unknown as Array<Doc<"goalLinks">>;

    const exportedTasks = tasks.flatMap((task) => {
      const exported = taskForUpload(task);
      return exported ? [defined(exported)] : [];
    });
    const taskIds = new Set(exportedTasks.map((task) => task.localId));
    const goalIds = new Set(goals.map((goal) => goal.clientId));
    // A task counts for the goal its newest link names (as goal progress
    // reads it), so only that link moves.
    const newestLink = new Map<string, Doc<"goalLinks">>();
    for (const link of links) {
      const current = newestLink.get(link.taskId);
      if (!current || link._creationTime > current._creationTime) newestLink.set(link.taskId, link);
    }
    const goalLinks = [...newestLink.values()]
      .filter((link) => taskIds.has(link.taskId) && goalIds.has(link.goalClientId))
      .map((link) => ({ taskLocalId: link.taskId, goalClientId: link.goalClientId }));

    const imageRows = (await db
      .query("taskImages")
      .withIndex("by_owner_task", (q) => q.eq("ownerTokenIdentifier", owner))
      .collect()) as unknown as Array<Doc<"taskImages">>;
    const images = imageRows
      .filter((image) => image.removedAt === undefined && image.state === "ready" && taskIds.has(image.taskId))
      .sort((left, right) => left.position - right.position)
      .map((image) => defined({ taskLocalId: image.taskId, taskImageId: String(image._id), caption: image.caption }));

    return {
      goals: goals.map((goal) => defined(goalForUpload(goal))),
      tasks: exportedTasks,
      goalLinks,
      images,
    } satisfies LocalWorkspaceExport;
  },
};

export const localUploadOverrides: Record<string, LocalOverride> = {
  "localUpload:exportWorkspace": exportWorkspace,
};
