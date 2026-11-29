import { v } from "convex/values";
import { mutation } from "./writeServer";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireTokenIdentifier } from "./authHelpers";
import { runIdempotentMutation } from "./automationIdempotency";
import { isIsoDate } from "./calendarImportModel";
import { addTaskForOwner } from "./tasks";

const MAX_UNDO = 200;
const MAX_REVIEW_BATCH = 100;

type ReviewPayload = { googleAccountId?: string };

function parsePayload(payloadJson: string | undefined): ReviewPayload {
  if (!payloadJson) return {};
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    return parsed && typeof parsed === "object" ? (parsed as ReviewPayload) : {};
  } catch {
    return {};
  }
}

/** The date a review row suggests: what the user picked earlier, else the
 *  deadline the mail named. */
export function suggestedReviewDate(row: Doc<"reviewQueue">): string | undefined {
  return row.scheduledDate ?? row.deadline;
}

/** Turns a pending review row into a task. With a date the task lands on the
 *  Timeline, without one in the Inbox. Gmail rows also get a ledger entry so
 *  "Undo" can put them back in review. */
export async function approveReviewRow(
  ctx: MutationCtx,
  owner: string,
  row: Doc<"reviewQueue">,
  deadline: string | undefined
): Promise<Id<"tasks">> {
  if (deadline !== undefined && !isIsoDate(deadline)) throw new Error("Invalid date");
  const now = Date.now();
  const taskId = await addTaskForOwner(ctx, owner, {
    title: row.title,
    description: row.description,
    deadline,
    source: row.provider === "gmail" ? "gmail" : "gcal",
    estimatedMinutes: row.estimatedMinutes,
    tags: row.tags,
  });
  await ctx.db.patch(row._id, { status: "approved", reviewedAt: now, updatedAt: now });

  if (row.provider !== "gmail") return taskId;
  const rawAccountId = parsePayload(row.payloadJson).googleAccountId;
  const accountId = rawAccountId ? ctx.db.normalizeId("googleAccounts", rawAccountId) : null;
  if (!accountId) return taskId;
  // An account unlinked since the scan is gone, but its ledger rows outlive
  // it; still record this one so Undo can put the mail back in review.
  const account = await ctx.db.get(accountId);
  if (account && account.ownerTokenIdentifier !== owner) return taskId;

  const decision = { decision: "imported" as const, taskId, decidedAt: now };
  const existing = await ctx.db
    .query("importLedger")
    .withIndex("by_owner_provider_key", (q) =>
      q.eq("ownerTokenIdentifier", owner).eq("provider", "gmail").eq("externalKey", row.externalId)
    )
    .first();
  if (existing) {
    await ctx.db.patch(existing._id, decision);
  } else {
    await ctx.db.insert("importLedger", {
      ownerTokenIdentifier: owner,
      provider: "gmail",
      googleAccountId: accountId,
      externalKey: row.externalId,
      ...decision,
    });
  }
  return taskId;
}

type GmailApproveResult = {
  taskIds: Id<"tasks">[];
  timelineCount: number;
  inboxCount: number;
  rejectedCount: number;
  skippedCount: number;
};

/** Approves and rejects Gmail review rows in one step. An approved row takes
 *  `deadline` when given, the Inbox for `null`, else its suggested date.
 *  Rows someone already reviewed are skipped. */
export const approveGmail = mutation({
  args: {
    idempotencyKey: v.string(),
    approve: v.array(
      v.object({
        reviewId: v.id("reviewQueue"),
        deadline: v.optional(v.union(v.string(), v.null())),
      })
    ),
    reject: v.array(v.id("reviewQueue")),
  },
  handler: async (ctx, args) => {
    const owner = await requireTokenIdentifier(ctx);
    if (args.approve.length > MAX_REVIEW_BATCH || args.reject.length > MAX_REVIEW_BATCH) {
      throw new Error("Too many review items at once");
    }
    for (const entry of args.approve) {
      if (typeof entry.deadline === "string" && !isIsoDate(entry.deadline)) throw new Error("Invalid date");
    }

    const { idempotencyKey, ...request } = args;
    const { result } = await runIdempotentMutation<GmailApproveResult>(ctx, {
      ownerTokenIdentifier: owner,
      idempotencyKey,
      operation: "intake.gmailApprove",
      request,
      execute: async () => {
        const load = async (reviewId: Id<"reviewQueue">) => {
          const row = await ctx.db.get(reviewId);
          if (!row || row.ownerTokenIdentifier !== owner || row.provider !== "gmail") {
            throw new Error("Review item not found");
          }
          return row;
        };

        const taskIds: Id<"tasks">[] = [];
        let timelineCount = 0;
        let inboxCount = 0;
        let rejectedCount = 0;
        let skippedCount = 0;
        const seen = new Set<string>();

        for (const entry of args.approve) {
          const row = await load(entry.reviewId);
          if (seen.has(row._id) || row.status !== "pending") {
            skippedCount += 1;
            continue;
          }
          seen.add(row._id);
          const deadline =
            entry.deadline === null ? undefined : (entry.deadline ?? suggestedReviewDate(row));
          taskIds.push(await approveReviewRow(ctx, owner, row, deadline));
          if (deadline) timelineCount += 1;
          else inboxCount += 1;
        }

        const now = Date.now();
        for (const reviewId of args.reject) {
          const row = await load(reviewId);
          if (seen.has(row._id) || row.status !== "pending") {
            skippedCount += 1;
            continue;
          }
          seen.add(row._id);
          await ctx.db.patch(row._id, { status: "rejected", reviewedAt: now, updatedAt: now });
          rejectedCount += 1;
        }

        return { taskIds, timelineCount, inboxCount, rejectedCount, skippedCount };
      },
    });
    return result;
  },
});

/** Undoes an import: removes the tasks it created and forgets their ledger
 *  rows, so the events show up as importable again and approved mail goes
 *  back to review. Only Google-imported tasks can be removed this way. Tasks
 *  that gained images since are kept. */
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
      const now = Date.now();
      for (const row of ledger) {
        if (row.provider === "gmail") {
          const review = await ctx.db
            .query("reviewQueue")
            .withIndex("by_owner_provider_external_id", (q) =>
              q.eq("ownerTokenIdentifier", owner).eq("provider", "gmail").eq("externalId", row.externalKey)
            )
            .first();
          if (review && review.status === "approved") {
            await ctx.db.patch(review._id, { status: "pending", reviewedAt: undefined, updatedAt: now });
          }
        }
        await ctx.db.delete(row._id);
      }
      await ctx.db.delete(taskId);
      removed += 1;
    }
    return { removed, kept };
  },
});
