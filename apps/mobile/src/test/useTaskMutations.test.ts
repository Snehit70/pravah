/** @vitest-environment happy-dom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { MobileTask } from "../components/TaskCard";
import { useTaskMutations } from "../hooks/useTaskMutations";

const useMutationMock = vi.fn();
const taskCompletedFeedbackMock = vi.fn();

vi.mock("convex/react", () => ({ useMutation: (...args: unknown[]) => useMutationMock(...args) }));
vi.mock("../widget/useHomeWidget", () => ({ noteTasksCompletedForWidget: async () => undefined }));
vi.mock("../lib/feedback", () => ({
  feedback: { error: vi.fn(), light: vi.fn(), medium: vi.fn(), success: vi.fn(), taskCompleted: (...args: unknown[]) => taskCompletedFeedbackMock(...args) },
}));
vi.mock("../lib/logger", () => ({
  classifyError: () => "network",
  createActionId: () => "mutation-test-action",
  mobileLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const makeId = (value: string) => value as Id<"tasks">;
const makeTask = (overrides: Partial<MobileTask> = {}): MobileTask => ({
  _id: makeId("task-1"),
  title: "Task",
  deadline: "2026-04-24",
  scheduledAt: 50,
  position: 0,
  updatedAt: 100,
  createdAt: 50,
  ...overrides,
});

function setupHook(
  serverTasks: MobileTask[],
  extra: Partial<Parameters<typeof useTaskMutations>[0]> = {},
) {
  const fns = Array.from({ length: 13 }, () => vi.fn().mockResolvedValue(undefined));
  const [
    completeTask, moveTask, , reopenTask, updateTask, ,
    , shiftScheduledTaskPosition, softDeleteTask, ,
    bulkSoftDeleteInboxTasks, restoreInboxTasks, restoreTask,
  ] = fns;
  let idx = 0;
  useMutationMock.mockImplementation(() => fns[idx++ % fns.length]);

  let optimisticState: MobileTask[] | null = null;
  let pendingMutations = 0;
  const setOptimisticTasks = vi.fn((update: MobileTask[] | null | ((p: MobileTask[] | null) => MobileTask[] | null)) => {
    optimisticState = typeof update === "function" ? update(optimisticState) : update;
    return optimisticState;
  });
  const setPendingMutations = vi.fn((update: number | ((p: number) => number)) => {
    pendingMutations = typeof update === "function" ? update(pendingMutations) : update;
    return pendingMutations;
  });
  const enqueueRetry = vi.fn();
  const showToast = vi.fn();
  const hook = renderHook(() =>
    useTaskMutations({
      serverTasks,
      setOptimisticTasks,
      setPendingMutations,
      enqueueRetry,
      showToast,
      today: "2026-04-24",
      hasPriorityBoundaryViolation: () => false,
      ...extra,
    }),
  );
  return {
    ...hook,
    fns: { completeTask, moveTask, updateTask, reopenTask, shiftScheduledTaskPosition, softDeleteTask, bulkSoftDeleteInboxTasks, restoreInboxTasks, restoreTask },
    enqueueRetry,
    showToast,
    getOptimistic: () => optimisticState,
    getPending: () => pendingMutations,
  };
}

describe("useTaskMutations", () => {
  beforeEach(() => {
    useMutationMock.mockReset();
    taskCompletedFeedbackMock.mockReset();
  });

  it("completes optimistically and replays Undo via reopen without rewriting deadline", async () => {
    const ctx = setupHook([makeTask()]);
    act(() => { ctx.result.current.markDone(makeId("task-1")); });

    await waitFor(() => expect(ctx.fns.completeTask).toHaveBeenCalledWith({ taskId: makeId("task-1") }));
    expect(ctx.getPending()).toBe(0);
    expect(taskCompletedFeedbackMock).toHaveBeenCalledTimes(1);

    const toast = ctx.showToast.mock.calls.at(-1)?.[0] as { action?: { label: string; run: () => void } };
    expect(toast.action?.label).toBe("Undo");
    act(() => { toast.action?.run(); });
    await waitFor(() => expect(ctx.fns.reopenTask).toHaveBeenCalledWith({ taskId: makeId("task-1") }));
    expect(ctx.fns.moveTask).not.toHaveBeenCalled();
  });

  it("deletes a task recoverably and restores it via Undo", async () => {
    const onTaskDeletionStarted = vi.fn();
    const onTaskRestored = vi.fn();
    const ctx = setupHook([makeTask()], { onTaskDeletionStarted, onTaskRestored });

    act(() => { ctx.result.current.deleteTask(makeId("task-1")); });
    await waitFor(() => expect(ctx.fns.softDeleteTask).toHaveBeenCalledWith({ taskId: makeId("task-1") }));
    expect(onTaskDeletionStarted).toHaveBeenCalledWith("task-1");

    const toast = ctx.showToast.mock.calls.at(-1)?.[0] as { action?: { run: () => void } };
    act(() => { toast.action?.run(); });
    await waitFor(() => expect(ctx.fns.restoreTask).toHaveBeenCalledWith({ taskId: makeId("task-1") }));
    expect(onTaskRestored).toHaveBeenCalledWith("task-1");
  });

  it("rolls back optimistic shift when mutation fails", async () => {
    const ctx = setupHook([makeTask({ position: 0 }), makeTask({ _id: makeId("task-2"), position: 1 })]);
    ctx.fns.shiftScheduledTaskPosition.mockRejectedValueOnce(new Error("network"));

    act(() => { ctx.result.current.shiftTimelineTask(makeId("task-1"), "2026-04-24", "down"); });
    await waitFor(() => expect(ctx.fns.shiftScheduledTaskPosition).toHaveBeenCalledWith({ taskId: makeId("task-1"), direction: "down" }));
    await waitFor(() => expect(ctx.showToast).toHaveBeenCalled());
    expect(ctx.getOptimistic()).toBeNull();
  });

  it("deletes and restores an Inbox batch via Undo, and enqueues retry on failure", async () => {
    const t1 = makeTask({ _id: makeId("task-1"), deadline: undefined });
    const t2 = makeTask({ _id: makeId("task-2"), deadline: undefined });
    const ctx = setupHook([t1, t2]);

    let ok = false;
    await act(async () => { ok = await ctx.result.current.deleteInboxTasks([t1._id, t2._id]); });
    expect(ok).toBe(true);
    expect(ctx.fns.bulkSoftDeleteInboxTasks).toHaveBeenCalledWith({ taskIds: [t1._id, t2._id] });
    expect(ctx.getOptimistic()).toEqual([]);

    const toast = ctx.showToast.mock.calls.at(-1)?.[0] as { message: string; action?: { run: () => void } };
    expect(toast.message).toBe("Deleted 2 tasks");
    act(() => { toast.action?.run(); });
    await waitFor(() => expect(ctx.fns.restoreInboxTasks).toHaveBeenCalledWith({ taskIds: [t1._id, t2._id] }));

    ctx.fns.bulkSoftDeleteInboxTasks.mockRejectedValueOnce(new Error("network"));
    await act(async () => { await ctx.result.current.deleteInboxTasks([t1._id]); });
    expect(ctx.enqueueRetry).toHaveBeenCalledWith({ label: "Retry delete", payload: { type: "deleteInboxTasks", taskIds: [t1._id] } });
  });

  it("sends deadline null when saving a move to inbox so Convex keeps the clear", async () => {
    const ctx = setupHook([makeTask({ deadline: "2026-04-24", time: "09:00" })]);
    await act(async () => {
      await ctx.result.current.handleSaveEdits({ taskId: makeId("task-1"), title: "Task", deadline: null, time: null });
    });
    expect(ctx.fns.updateTask).toHaveBeenCalledWith({
      taskId: makeId("task-1"), title: "Task", description: undefined, deadline: null, time: null, priority: undefined,
    });
    expect(ctx.getOptimistic()?.[0]?.deadline).toBeUndefined();
    expect(ctx.getOptimistic()?.[0]?.time).toBeUndefined();
  });
});
