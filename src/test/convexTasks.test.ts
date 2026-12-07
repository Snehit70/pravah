import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import {
  addTask, bulkReschedule, bulkSoftDeleteInboxTasks, completeTask, getTimeline,
  listTasks, listTodayCompletedTasks, migrateAllNativeTasksToDeadlineModel,
  migrateNativeTasksToDeadlineModel, moveTask, reopenTask, restoreInboxTasks,
  restoreTask, softDeleteTask, updateTask,
} from "../../convex/tasks";
import { callHandler, createAuthedCtx, createMemoryDb } from "./convexDbStub";

const makeId = (v: string) => v as Id<"tasks">;

describe("convex/tasks handlers", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("includes legacy scheduledDate tasks when listing by date", async () => {
    const deadlineTask = { _id: makeId("deadline-task"), ownerTokenIdentifier: "user-1", deadline: "2026-09-15", position: 0, createdAt: 1, updatedAt: 1 };
    const legacyTask = { _id: makeId("legacy-task"), ownerTokenIdentifier: "user-1", scheduledDate: "2026-09-15", status: "scheduled", position: 1, createdAt: 1, updatedAt: 1 };
    const otherDay = { _id: makeId("other-day"), ownerTokenIdentifier: "user-1", scheduledDate: "2026-09-16", status: "scheduled", position: 0, createdAt: 1, updatedAt: 1 };
    const db = {
      query: vi.fn().mockReturnValue({
        withIndex: vi.fn((name: string) => ({
          collect: vi.fn().mockResolvedValue(name === "by_owner_deadline_position" ? [deadlineTask] : [legacyTask, otherDay]),
        })),
      }),
    };
    const res = await callHandler<Array<{ _id: Id<"tasks"> }>>(listTasks, createAuthedCtx(db), { date: "2026-09-15" });
    expect(res.map((t) => t._id)).toEqual([deadlineTask._id, legacyTask._id]);
  });

  it("handles recoverable task delete, preserves completed state, rejects expired restore, and shifts collided positions", async () => {
    const db = createMemoryDb();
    const completedId = await db.insert("tasks", { ownerTokenIdentifier: "user-1", completedAt: 1_000, deadline: "2026-08-08", position: 2, createdAt: 1, updatedAt: 1_000 });
    const ctx = createAuthedCtx(db);

    vi.spyOn(Date, "now").mockReturnValue(10_000);
    await callHandler(softDeleteTask, ctx, { taskId: completedId });
    expect(await db.get(completedId)).toMatchObject({ cancelledAt: 10_000, completedAt: 1_000 });
    vi.spyOn(Date, "now").mockReturnValue(20_000);
    await callHandler(restoreTask, ctx, { taskId: completedId });
    expect(await db.get(completedId)).toMatchObject({ cancelledAt: undefined, completedAt: 1_000, position: 2 });

    const expiredId = await db.insert("tasks", { ownerTokenIdentifier: "user-1", cancelledAt: 1_000, deadline: "2026-08-08", position: 0, createdAt: 1, updatedAt: 1_000 });
    vi.spyOn(Date, "now").mockReturnValue(1_000 + 30 * 60 * 1000);
    await expect(callHandler(restoreTask, ctx, { taskId: expiredId })).rejects.toThrow("Task recovery window expired");

    const collidedId = makeId("active-task");
    const restoredId = makeId("restored-task");
    const rows = [
      { _id: restoredId, ownerTokenIdentifier: "user-1", cancelledAt: 1_000, deadline: "2026-08-08", priority: "p1", position: 1, createdAt: 1, updatedAt: 1_000 },
      { _id: collidedId, ownerTokenIdentifier: "user-1", deadline: "2026-08-08", priority: "p1", position: 1, createdAt: 2, updatedAt: 2 },
    ];
    const map = new Map(rows.map((r) => [r._id, r]));
    const dbShift = {
      get: vi.fn(async (id: Id<"tasks">) => map.get(id)),
      query: vi.fn().mockReturnValue({ withIndex: vi.fn().mockReturnValue({ collect: vi.fn().mockResolvedValue(rows) }) }),
      patch: vi.fn(async (id: Id<"tasks">, p: Record<string, unknown>) => Object.assign(map.get(id)!, p)),
    };
    vi.spyOn(Date, "now").mockReturnValue(20_000);
    await callHandler(restoreTask, createAuthedCtx(dbShift), { taskId: restoredId });
    expect(dbShift.patch).toHaveBeenNthCalledWith(1, collidedId, { position: 2, updatedAt: 20_000 });
    expect(dbShift.patch).toHaveBeenNthCalledWith(2, restoredId, { cancelledAt: undefined, updatedAt: 20_000 });
  });

  it("rejects non-Inbox batch deletions and restores Inbox priority-section positions", async () => {
    const db = createMemoryDb();
    const inboxId = await db.insert("tasks", { ownerTokenIdentifier: "user-1", position: 0, createdAt: 1, updatedAt: 1 });
    const schedId = await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: "2026-07-28", position: 0, createdAt: 1, updatedAt: 1 });
    await expect(callHandler(bulkSoftDeleteInboxTasks, createAuthedCtx(db), { taskIds: [inboxId, schedId] })).rejects.toThrow("Task is not in Inbox");
    expect(db.patch).not.toHaveBeenCalled();

    vi.spyOn(Date, "now").mockReturnValue(120);
    const firstP1 = makeId("first-p1"), secondP1 = makeId("second-p1"), onlyP2 = makeId("only-p2"), activeP1 = makeId("active-p1"), activeP2 = makeId("active-p2");
    const tasks = [
      { _id: firstP1, ownerTokenIdentifier: "user-1", cancelledAt: 100, priority: "p1", position: 1, createdAt: 1, updatedAt: 100 },
      { _id: secondP1, ownerTokenIdentifier: "user-1", cancelledAt: 100, priority: "p1", position: 3, createdAt: 1, updatedAt: 100 },
      { _id: onlyP2, ownerTokenIdentifier: "user-1", cancelledAt: 100, priority: "p2", position: 0, createdAt: 1, updatedAt: 100 },
      { _id: activeP1, ownerTokenIdentifier: "user-1", priority: "p1", position: 2, createdAt: 1, updatedAt: 1 },
      { _id: activeP2, ownerTokenIdentifier: "user-1", priority: "p2", position: 3, createdAt: 1, updatedAt: 1 },
    ];
    const map = new Map(tasks.map((t) => [t._id, t]));
    const batchDb = {
      get: vi.fn(async (id: Id<"tasks">) => map.get(id)),
      query: vi.fn().mockReturnValue({ withIndex: vi.fn().mockReturnValue({ collect: vi.fn().mockResolvedValue(tasks) }) }),
      patch: vi.fn().mockResolvedValue(undefined),
    };
    await callHandler(restoreInboxTasks, createAuthedCtx(batchDb), { taskIds: [firstP1, secondP1, onlyP2] });
    expect(batchDb.patch).toHaveBeenNthCalledWith(1, activeP1, { position: 4, updatedAt: expect.any(Number) });
    expect(batchDb.patch).toHaveBeenNthCalledWith(2, activeP2, { position: 4, updatedAt: expect.any(Number) });
    expect(batchDb.patch).toHaveBeenNthCalledWith(5, onlyP2, { cancelledAt: undefined, updatedAt: expect.any(Number) });
  });

  it("migrates native tasks onto deadline/scheduledAt/completedAt for single owner and global rollout", async () => {
    const db = createMemoryDb();
    const nativeSched = await db.insert("tasks", { ownerTokenIdentifier: "user-1", source: "manual", deadline: "2026-04-20", scheduledDate: "2026-04-12", status: "scheduled", type: "deadline", createdAt: 100, updatedAt: 150 });
    const nativeDone = await db.insert("tasks", { ownerTokenIdentifier: "user-1", source: "ai-agent", deadline: "2026-04-10", scheduledDate: "2026-04-10", status: "completed", type: "deadline", createdAt: 200, updatedAt: 260 });
    await db.insert("tasks", { ownerTokenIdentifier: "user-1", source: "gcal", deadline: "2026-04-14", scheduledDate: "2026-04-14", status: "scheduled", type: "deadline", createdAt: 300, updatedAt: 320 });

    const singleRes = await callHandler(migrateNativeTasksToDeadlineModel, createAuthedCtx(db));
    expect(singleRes).toMatchObject({ migratedCount: 2, migratedTaskIds: [nativeSched, nativeDone] });
    expect(db.patch).toHaveBeenNthCalledWith(1, nativeSched, {
      deadline: "2026-04-12", scheduledAt: 100, completedAt: undefined, cancelledAt: undefined,
      scheduledDate: undefined, status: undefined, type: undefined, updatedAt: 150,
    });

    const allDb = createMemoryDb();
    const otherOwner = await allDb.insert("tasks", { ownerTokenIdentifier: "user-2", source: "manual", scheduledDate: "2026-05-01", createdAt: 10, updatedAt: 20 });
    await allDb.insert("tasks", { ownerTokenIdentifier: "user-3", source: "gcal", scheduledDate: "2026-05-02", createdAt: 30, updatedAt: 40 });
    await expect(callHandler(migrateAllNativeTasksToDeadlineModel, { db: allDb })).resolves.toEqual({ migratedCount: 1, migratedTaskIds: [otherOwner] });
  });

  it("adds tasks, moves active deadlines, handles null clears vs omitted fields, and toggles completion", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-15T09:30:00.000Z"));
    const db = createMemoryDb();
    const ctx = createAuthedCtx(db);
    await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: "2026-04-15", position: 2 });
    const newId = await callHandler<Id<"tasks">>(addTask, ctx, { title: "Ship report", deadline: "2026-04-15" });
    expect(await db.get(newId)).toMatchObject({ deadline: "2026-04-15", scheduledAt: 1776245400000, position: 3, source: "manual" });

    await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: "2026-04-12", position: 4 });
    await callHandler(moveTask, ctx, { taskId: newId, targetDate: "2026-04-12" });
    expect(await db.get(newId)).toMatchObject({ deadline: "2026-04-12", position: 5 });

    await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: undefined, position: 2 });
    await callHandler(updateTask, ctx, { taskId: newId, deadline: null, title: "Back to inbox", description: "Keep" });
    expect(await db.get(newId)).toMatchObject({ title: "Back to inbox", deadline: undefined, time: undefined, position: 3 });

    await callHandler(updateTask, ctx, { taskId: newId, title: "Retitle only" });
    expect(await db.get(newId)).toMatchObject({ title: "Retitle only", description: "Keep" });

    await callHandler(updateTask, ctx, JSON.parse(JSON.stringify({ taskId: newId, description: null, priority: null })));
    expect(await db.get(newId)).toMatchObject({ description: undefined, priority: undefined });

    await callHandler(completeTask, ctx, { taskId: newId });
    expect(await db.get(newId)).toMatchObject({ completedAt: 1776245400000 });
    await callHandler(completeTask, ctx, { taskId: newId });
    expect((await db.get(newId))?.completedAt).toBe(1776245400000);
    await callHandler(reopenTask, ctx, { taskId: newId });
    expect((await db.get(newId))?.completedAt).toBeUndefined();
  });

  it("groups timeline tasks, filters today's completions by bounds, and bulk-reschedules active tasks only", async () => {
    const db = createMemoryDb();
    const ctx = createAuthedCtx(db);
    const overdue = await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: "2026-04-01", createdAt: 1, updatedAt: 1, position: 1 });
    const done = await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: "2026-04-20", completedAt: 150, createdAt: 1, updatedAt: 150, position: 0 });
    const week = await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: "2026-04-24", createdAt: 1, updatedAt: 1, position: 0 });
    const cancelled = await db.insert("tasks", { ownerTokenIdentifier: "user-1", deadline: "2026-04-22", cancelledAt: 123, createdAt: 1, updatedAt: 123, position: 2 });

    const timeline = await callHandler<Record<string, Array<{ _id: string }>>>(getTimeline, ctx, { endDate: "2026-04-24" });
    expect(Object.keys(timeline).sort()).toEqual(["2026-04-01", "2026-04-24"]);
    expect(timeline["2026-04-01"][0]._id).toBe(overdue);
    expect(timeline["2026-04-24"][0]._id).toBe(week);

    await db.insert("tasks", { ownerTokenIdentifier: "user-1", completedAt: 99, scheduledAt: 1, position: 0, createdAt: 1, updatedAt: 99 });
    await db.insert("tasks", { ownerTokenIdentifier: "user-1", completedAt: 200, scheduledAt: 1, position: 0, createdAt: 1, updatedAt: 200 });
    const completedToday = await callHandler<Array<{ _id: string }>>(listTodayCompletedTasks, ctx, { dayStartMs: 100, dayEndMs: 200 });
    expect(completedToday.map((t) => t._id)).toEqual([done]);

    const res = await callHandler(bulkReschedule, ctx, { taskIds: [overdue, week, done, cancelled], targetDate: "2026-04-12" });
    expect(res).toEqual({ movedCount: 2, skippedTaskIds: [done, cancelled] });
    expect(await db.get(overdue)).toMatchObject({ deadline: "2026-04-12", position: 0 });
    expect(await db.get(week)).toMatchObject({ deadline: "2026-04-12", position: 1 });
  });
});
