import { v } from "convex/values";
import { mutation } from "./writeServer";
import type { Id } from "./_generated/dataModel";
import { requireTokenIdentifier } from "./authHelpers";

const MAX_UNDO = 200;

/** Undoes an import: removes the tasks it created and forgets their ledger
 *  rows, so the events show up as importable again. Only Google-imported
 *  tasks can be removed this way. Tasks that gained images since are kept. */
export const undoImport = mutation({
  args: { taskIds: v.array(v.id("tasks")) },
  handler: async (ctx, args) => {
    const owner = await requireTokenIdentifier(ctx);
    if (args.taskIds.length > MAX_UNDO) throw new Error("Too many tasks to undo");

    const unique = Array.from(new Set(args.taskIds.map(String))) as Id<"tasks">[];
    for (const taskId of unique) {
      const task = await ctx.db.get(taskId);
      if (!task) continue;
      if (task.ownerTokenIdentifier !== owner) throw new Error("Task not found");
      if (task.source !== "gcal" && task.source !== "gmail") {
        throw new Error("Only imported tasks can be undone");
      }
    }

    let removed = 0;
    let kept = 0;
    for (const taskId of unique) {
      const task = await ctx.db.get(taskId);
      if (!task) continue;
      const image = await ctx.db
        .query("taskImages")
        .withIndex("by_owner_task", (q) => q.eq("ownerTokenIdentifier", owner).eq("taskId", taskId))
        .first();
      if (image) {
        kept += 1;
        continue;
      }
      const links = await ctx.db
        .query("goalLinks")
        .withIndex("by_owner_task", (q) => q.eq("ownerTokenIdentifier", owner).eq("taskId", String(taskId)))
        .collect();
      for (const link of links) await ctx.db.delete(link._id);
      const ledger = await ctx.db
        .query("importLedger")
        .withIndex("by_owner_task", (q) => q.eq("ownerTokenIdentifier", owner).eq("taskId", taskId))
        .collect();
      for (const row of ledger) await ctx.db.delete(row._id);
      await ctx.db.delete(taskId);
      removed += 1;
    }
    return { removed, kept };
  },
});
