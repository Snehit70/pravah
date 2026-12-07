/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConfirm = vi.fn(async () => true);
let hideGoalLinkedTasksFromInbox = false;

vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => mockConfirm }));
vi.mock("../hooks/useGoals", () => ({
  useGoals: () => ({ goals: [{ id: "goal1", text: "Blog" }] }),
  useGoalLinks: () => ({ task1: "goal1" }),
}));
vi.mock("../hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({ prefs: { hideGoalLinkedTasksFromInbox }, setPreference: vi.fn(), ready: true }),
}));
vi.mock("../components/LoadingSkeleton", () => ({
  TaskListSkeleton: ({ variant }: { variant: string }) => React.createElement("div", { "data-testid": `skeleton-${variant}` }),
}));
vi.mock("../components/QuickScheduleSheet", () => ({
  QuickScheduleSheet: ({ visible, onPick }: { visible: boolean; onPick: (d: string) => void }) =>
    visible ? React.createElement("button", { type: "button", onClick: () => onPick("2026-07-20") }, "quick-pick") : null,
}));
vi.mock("../components/InboxTaskRow", () => ({
  InboxTaskRow: ({ task, goalName, selectMode, selected, onPress, onLongPress, onToggleSelect, onSchedule }: {
    task: { _id: string; title: string };
    goalName?: string;
    selectMode: boolean;
    selected: boolean;
    onPress: (t: unknown) => void;
    onLongPress: (id: string) => void;
    onToggleSelect: (id: string) => void;
    onSchedule: (id: string) => void;
  }) =>
    React.createElement("div", { "data-testid": `task-${task._id}` },
      goalName ? React.createElement("span", { "data-testid": `goal-${task._id}` }, goalName) : null,
      selectMode && selected ? React.createElement("span", { "data-testid": `selected-${task._id}` }) : null,
      React.createElement("button", { type: "button", onClick: () => (selectMode ? onToggleSelect(task._id) : onPress(task)) }, `row-${task._id}`),
      React.createElement("button", { type: "button", onClick: () => onLongPress(task._id) }, `long-${task._id}`),
      React.createElement("button", { type: "button", onClick: () => onSchedule(task._id) }, `sched-${task._id}`),
      React.createElement("span", {}, task.title),
    ),
}));

import { InboxScreen } from "../screens/InboxScreen";
import type { MobileTask } from "../components/TaskCard";
import type { Id } from "../../../../convex/_generated/dataModel";

const sampleTasks: MobileTask[] = [
  { _id: "task1" as Id<"tasks">, title: "Task 1", scheduledAt: 100, priority: "p1", position: 0, updatedAt: 1000, createdAt: 100 },
  { _id: "task2" as Id<"tasks">, title: "Task 2", scheduledAt: 200, priority: "p2", position: 1, updatedAt: 2000, createdAt: 200 },
];

describe("InboxScreen", () => {
  const onCapture = vi.fn();
  const onEditTask = vi.fn();
  const onScheduleToDate = vi.fn();
  const onMarkManyDone = vi.fn(async () => true);
  const onDeleteMany = vi.fn(async () => true);
  const renderInbox = (overrides: Partial<React.ComponentProps<typeof InboxScreen>> = {}) =>
    render(
      <InboxScreen
        tasks={sampleTasks}
        isLoading={false}
        isRefreshing={false}
        tabBarHeight={60}
        onRefresh={vi.fn(async () => undefined)}
        onCapture={onCapture}
        onEditTask={onEditTask}
        onScheduleToDate={onScheduleToDate}
        onMarkManyDone={onMarkManyDone}
        onDeleteMany={onDeleteMany}
        canAct
        {...overrides}
      />,
    );

  beforeEach(() => { vi.clearAllMocks(); mockConfirm.mockResolvedValue(true); hideGoalLinkedTasksFromInbox = false; });

  it("handles loading, empty capture, and priority/no-priority groups", () => {
    const { rerender } = renderInbox({ tasks: [], isLoading: true });
    expect(screen.getByTestId("skeleton-inbox")).toBeTruthy();

    rerender(<InboxScreen tasks={[]} isLoading={false} isRefreshing={false} tabBarHeight={60} onRefresh={vi.fn(async () => undefined)} onCapture={onCapture} onEditTask={onEditTask} onScheduleToDate={onScheduleToDate} onMarkManyDone={onMarkManyDone} onDeleteMany={onDeleteMany} canAct />);
    fireEvent.click(screen.getByRole("button", { name: /capture a task/i }));
    expect(onCapture).toHaveBeenCalledTimes(1);

    const noPriority = { ...sampleTasks[0], _id: "task3" as Id<"tasks">, title: "Unprioritized", priority: undefined };
    renderInbox({ tasks: [...sampleTasks, noPriority] });
    expect(screen.getByTestId("goal-task1").textContent).toBe("Blog");
    fireEvent.click(screen.getByRole("button", { name: "Priority 1, 1 task" }));
    expect(screen.queryByTestId("task-task1")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open 1 task without a priority" }));
    expect(screen.getByTestId("task-task3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByTestId("task-task3")).toBeNull();
  });

  it("routes edit, quick schedule, select-mode bulk actions, and goal hiding", async () => {
    renderInbox();
    fireEvent.click(screen.getByRole("button", { name: "row-task1" }));
    expect(onEditTask).toHaveBeenCalledWith(expect.objectContaining({ _id: "task1" }));

    fireEvent.click(screen.getByRole("button", { name: "sched-task1" }));
    fireEvent.click(screen.getByRole("button", { name: "quick-pick" }));
    expect(onScheduleToDate).toHaveBeenCalledWith("task1", "2026-07-20");

    fireEvent.click(screen.getByRole("button", { name: "long-task1" }));
    fireEvent.click(screen.getByRole("button", { name: "row-task2" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /mark 2 tasks as done/i })); });
    expect(onMarkManyDone).toHaveBeenCalledWith(["task1", "task2"]);

    fireEvent.click(screen.getByRole("button", { name: "long-task1" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete 1 task" })); });
    expect(onDeleteMany).toHaveBeenCalledWith(["task1"]);

    hideGoalLinkedTasksFromInbox = true;
    renderInbox({ tasks: [sampleTasks[0]] });
    expect(screen.getByText(/goal-linked tasks are hidden/i)).toBeTruthy();
  });
});
