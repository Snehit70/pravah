/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { MobileTask } from "../components/TaskCard";

vi.mock("../components/FlatListWithScrollbar", async () => {
  const { FlatList } = await import("react-native");
  return {
    FlatListWithScrollbar: (props: React.ComponentProps<typeof FlatList> & { onEndReached?: () => void }) => (
      <FlatList
        {...props}
        ListFooterComponent={
          <>
            {props.ListFooterComponent}
            {props.onEndReached && (
              <button type="button" aria-label="reach-end" onClick={props.onEndReached}>end</button>
            )}
          </>
        }
      />
    ),
  };
});

vi.mock("../components/TimelineTaskRow", () => ({
  TimelineTaskRow: ({
    task, goalName, selectMode, selected, onPress, onLongPress, onToggleSelect, onComplete,
  }: {
    task: { _id: string; title: string };
    goalName?: string;
    selectMode?: boolean;
    selected?: boolean;
    onPress?: () => void;
    onLongPress?: () => void;
    onToggleSelect?: () => void;
    onComplete?: () => void;
  }) => (
    <div data-testid={`task-${task._id}`}>
      <span>{task.title}</span>
      {goalName && <span data-testid={`goal-${task._id}`}>{goalName}</span>}
      {selected && <span data-testid={`selected-${task._id}`}>selected</span>}
      <button type="button" aria-label={`row-${task._id}`} onClick={selectMode ? onToggleSelect : onPress}>row</button>
      <button type="button" aria-label={`long-${task._id}`} onClick={onLongPress}>long</button>
      {onComplete && <button type="button" aria-label={`complete-${task._id}`} onClick={onComplete}>done</button>}
    </div>
  ),
}));

vi.mock("../components/QuickScheduleSheet", () => ({
  QuickScheduleSheet: ({ visible, onPick }: { visible: boolean; onPick: (iso: string) => void }) =>
    visible ? <button type="button" aria-label="quick-pick" onClick={() => onPick("2026-05-09")}>pick</button> : null,
}));

vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => vi.fn(async () => true) }));

vi.mock("../components/LoadingSkeleton", () => ({
  TaskListSkeleton: ({ variant, todayDate }: { variant: string; todayDate?: string }) => (
    <div data-testid={`skeleton-${variant}`}>{todayDate ?? null}</div>
  ),
  LaterDatesSkeleton: () => <div data-testid="skeleton-later-dates" />,
}));

vi.mock("../components/TimelineDayCarousel", () => ({
  TimelineDayCarousel: ({ sections }: { sections: unknown[] }) => (
    <div data-testid="day-carousel">{`carousel:${sections.length}`}</div>
  ),
}));

vi.mock("../components/TimelineSectionHeader", () => ({
  TimelineSectionHeader: ({ label, isToday }: { label: string; isToday: boolean }) => (
    <div data-testid={`section-header-${isToday ? "today" : "other"}`}>{label}</div>
  ),
}));

vi.mock("../lib/dates", () => ({
  dateLabel: (d: string, today: string, tomorrow: string) =>
    d === today ? "TODAY" : d === tomorrow ? "TOMORROW" : d,
  weekdayDate: () => "MON · MAY 4",
}));

import { TimelineScreen } from "../screens/TimelineScreen";

const makeTask = (id: string, deadline: string, overrides: Partial<MobileTask> = {}): MobileTask => ({
  _id: id as Id<"tasks">,
  title: `Task ${id}`,
  deadline,
  scheduledAt: 500,
  priority: "p1",
  position: 0,
  updatedAt: 1000,
  createdAt: 500,
  ...overrides,
});

const sampleSections: [string, MobileTask[]][] = [
  ["2026-05-04", [makeTask("task1", "2026-05-04"), makeTask("task2", "2026-05-04", { priority: "p2", position: 1 })]],
  ["2026-05-05", [makeTask("task3", "2026-05-05", { position: 0 })]],
];

const extendedSections: [string, MobileTask[]][] = [
  ...sampleSections,
  ["2026-05-06", [makeTask("task4", "2026-05-06")]],
  ["2026-05-07", [makeTask("task5", "2026-05-07", { priority: "p3" })]],
];

describe("TimelineScreen", () => {
  const baseProps = {
    today: "2026-05-04",
    tomorrow: "2026-05-05",
    isLoading: false,
    isRefreshing: false,
    tabBarHeight: 60,
    onRefresh: vi.fn(async () => undefined),
  };

  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.useRealTimers(); });

  it("handles loading skeletons, empty state, and carousel mode switches", () => {
    const { rerender } = render(<TimelineScreen {...baseProps} sections={[]} isLoading />);
    expect(screen.getByTestId("skeleton-timeline").textContent).toBe("MON · MAY 4");
    expect(screen.queryByText("Today is clear.")).toBeNull();

    rerender(<TimelineScreen {...baseProps} sections={[]} isLoading layout="carousel" />);
    expect(screen.getByTestId("skeleton-timeline")).toBeTruthy();
    expect(screen.queryByTestId("day-carousel")).toBeNull();

    rerender(<TimelineScreen {...baseProps} sections={[]} />);
    expect(screen.getByText("Today is clear.")).toBeTruthy();

    rerender(<TimelineScreen {...baseProps} sections={sampleSections} layout="carousel" />);
    expect(screen.getByTestId("day-carousel").textContent).toBe("carousel:2");
    expect(screen.queryByTestId("task-task1")).toBeNull();
  });

  it("renders sections, goal names, Today progress denominator, and Today Done fold", () => {
    const onReopenTask = vi.fn();
    const completed = [makeTask("completed-today", "2026-05-04", { title: "Completed Today", completedAt: new Date(2026, 4, 4, 11, 42).getTime() })];
    const { rerender } = render(
      <TimelineScreen
        {...baseProps}
        sections={sampleSections}
        completedTasks={completed}
        getGoalName={(id) => (id === "task1" ? "Blog" : undefined)}
        onReopenTask={onReopenTask}
      />,
    );

    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("1 of 3 done")).toBeTruthy();
    expect(screen.getByTestId("section-header-other").textContent).toContain("TOMORROW");
    expect(screen.getByTestId("goal-task1").textContent).toBe("Blog");
    expect(screen.queryByTestId("goal-task2")).toBeNull();

    expect(screen.getByText("Completed Today")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark Completed Today incomplete" }));
    expect(onReopenTask).toHaveBeenCalledWith("completed-today");

    rerender(<TimelineScreen {...baseProps} sections={[sampleSections[1]]} completedTasks={completed} />);
    expect(screen.getByText("Today is clear")).toBeTruthy();
    expect(screen.getByText("Completed Today")).toBeTruthy();
  });

  it("triggers row edit/complete actions and releases large batches incrementally", () => {
    vi.useFakeTimers();
    const onEditTask = vi.fn();
    const onCompleteTask = vi.fn();
    const bulk = Array.from({ length: 30 }, (_, i) => makeTask(`bulk-${i}`, "2026-05-04", { scheduledAt: i, position: i }));
    render(<TimelineScreen {...baseProps} sections={[["2026-05-04", bulk]]} onEditTask={onEditTask} onCompleteTask={onCompleteTask} />);

    fireEvent.click(screen.getByRole("button", { name: "row-bulk-0" }));
    expect(onEditTask).toHaveBeenCalledWith(expect.objectContaining({ _id: "bulk-0" }));
    fireEvent.click(screen.getByRole("button", { name: "complete-bulk-1" }));
    expect(onCompleteTask).toHaveBeenCalledWith("bulk-1");

    expect(screen.getByTestId("task-bulk-22")).toBeTruthy();
    expect(screen.queryByTestId("task-bulk-23")).toBeNull();
    act(() => { vi.advanceTimersByTime(32); });
    expect(screen.getByTestId("task-bulk-29")).toBeTruthy();
  });

  it("collapses overdue tasks into a review entry whether or not triage is wired", () => {
    const overdueSections: [string, MobileTask[]][] = [["2026-05-01", [makeTask("od1", "2026-05-01")]], ...sampleSections];
    const onOpenOverdue = vi.fn();
    const { rerender } = render(
      <TimelineScreen {...baseProps} sections={overdueSections} overdueCount={1} onOpenOverdue={onOpenOverdue} />,
    );
    expect(screen.queryByTestId("task-od1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review 1 overdue tasks" }));
    expect(onOpenOverdue).toHaveBeenCalledTimes(1);

    rerender(<TimelineScreen {...baseProps} sections={overdueSections} overdueCount={1} />);
    expect(screen.getByText("1 overdue")).toBeTruthy();
    expect(screen.getByText("Needs review")).toBeTruthy();
  });

  it("reveals loaded later sections before requesting more remote dates", () => {
    const onNeedLaterDates = vi.fn();
    render(<TimelineScreen {...baseProps} sections={extendedSections} onNeedLaterDates={onNeedLaterDates} />);
    expect(screen.queryByTestId("task-task5")).toBeNull();
    expect(screen.queryByText(/load later dates/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "reach-end" }));
    expect(onNeedLaterDates).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /show 1 later tasks/i }));
    expect(screen.getByTestId("task-task5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "reach-end" }));
    expect(onNeedLaterDates).toHaveBeenCalledTimes(1);

    onNeedLaterDates.mockClear();
    const laterView = render(<TimelineScreen {...baseProps} sections={sampleSections} onNeedLaterDates={onNeedLaterDates} />);
    fireEvent.click(laterView.getByRole("button", { name: /show later dates/i }));
    expect(onNeedLaterDates).toHaveBeenCalledTimes(1);

    laterView.rerender(<TimelineScreen {...baseProps} sections={sampleSections} isLaterDatesLoading />);
    expect(laterView.getByTestId("skeleton-later-dates")).toBeTruthy();
  });

  it("ignores long-press without bulk handlers and completes/reschedules in select mode", async () => {
    const overdueSections: [string, MobileTask[]][] = [["2026-05-01", [makeTask("od1", "2026-05-01")]], ...sampleSections];
    const onMarkManyDone = vi.fn(async () => true);
    const onScheduleMany = vi.fn(async () => true);
    const { rerender } = render(<TimelineScreen {...baseProps} sections={sampleSections} />);

    fireEvent.click(screen.getByRole("button", { name: "long-task1" }));
    expect(screen.queryByText("1 selected")).toBeNull();

    rerender(
      <TimelineScreen
        {...baseProps}
        sections={overdueSections}
        overdueCount={1}
        onOpenOverdue={vi.fn()}
        onMarkManyDone={onMarkManyDone}
        onScheduleMany={onScheduleMany}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "long-task1" }));
    fireEvent.click(screen.getByRole("button", { name: "row-task3" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(screen.queryByTestId("task-od1")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reschedule 2 tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "quick-pick" }));
    await waitFor(() => expect(onScheduleMany).toHaveBeenCalledWith(["task1", "task3"], "2026-05-09"));

    fireEvent.click(screen.getByRole("button", { name: "long-task1" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark 3 tasks as done" }));
    await waitFor(() => expect(onMarkManyDone).toHaveBeenCalledWith(["task1", "task2", "task3"]));
    expect(screen.queryByText("3 selected")).toBeNull();
  });
});
