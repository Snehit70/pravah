import { describe, expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { getTaskCancelledAt, getTaskCompletedAt, getTaskDeadline, getTaskState, isInboxTask, isTimelineTask } from "../../convex/taskLifecycle";
import { compareTaskOrder, hasPriorityBoundaryViolation, taskPlacement, taskPriorityRank } from "../lib/taskLifecycle";
import { canScheduleTaskOnDate, getReorderedTaskIdsForDay, isDateDropId } from "../lib/taskRules";
import type { Task } from "../types";

const makeTask = (overrides: Partial<Task> = {}): Task => ({
  _id: "task" as Id<"tasks">,
  title: "Task",
  position: 0,
  scheduledAt: 1,
  createdBy: "user",
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe("taskLifecycle & rules", () => {
  it("classifies placement and legacy Convex fallbacks", () => {
    expect(taskPlacement(makeTask({ deadline: "2026-06-16" }))).toBe("timeline");
    expect(taskPlacement(makeTask())).toBe("inbox");
    expect(taskPlacement(makeTask({ deadline: "2026-06-16", completedAt: 1 }))).toBe("completed");
    expect(taskPlacement(makeTask({ deadline: "2026-06-16", completedAt: 1, cancelledAt: 2 }))).toBe("cancelled");

    const legacy = { scheduledDate: "2026-06-16", updatedAt: 1 };
    expect([getTaskDeadline(legacy), getTaskState(legacy), isTimelineTask(legacy), isInboxTask(legacy)]).toEqual(["2026-06-16", "scheduled", true, false]);
    expect(getTaskCompletedAt({ status: "completed", updatedAt: 123 })).toBe(123);
    expect(getTaskCancelledAt({ status: "cancelled", updatedAt: 456 })).toBe(456);
  });

  it("validates scheduling dates, priority ranking, and reorder boundaries", () => {
    expect([isDateDropId("2026-04-08"), isDateDropId("2026-4-8"), isDateDropId("task_123")]).toEqual([true, false, false]);
    expect([canScheduleTaskOnDate(makeTask(), "2026-12-31"), canScheduleTaskOnDate(makeTask(), "invalid")]).toEqual([true, false]);

    const a = makeTask({ _id: "a" as Id<"tasks">, priority: "p1", position: 0 });
    const b = makeTask({ _id: "b" as Id<"tasks">, priority: "p1", position: 1 });
    const c = makeTask({ _id: "c" as Id<"tasks">, priority: "p2", position: 2 });
    const none = makeTask({ _id: "d" as Id<"tasks">, position: 0 });

    expect([taskPriorityRank("p1"), taskPriorityRank("p2"), taskPriorityRank("p3"), taskPriorityRank(undefined)]).toEqual([0, 1, 2, 3]);
    expect([c, b, a, none].sort(compareTaskOrder).map((t) => t._id)).toEqual(["a", "b", "c", "d"]);
    expect(getReorderedTaskIdsForDay([a, b, c], a._id, c._id)).toEqual([b._id, c._id, a._id]);
    expect(getReorderedTaskIdsForDay([a], a._id, "missing")).toBeNull();
    expect(hasPriorityBoundaryViolation([a, c, none], [a, c, none])).toBe(false);
    expect(hasPriorityBoundaryViolation([a, c, none], [c, a, none])).toBe(true);
  });
});
