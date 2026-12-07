/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { MobileTask } from "../components/TaskCard";
import { flatListState } from "./mocks/react-native";

vi.mock("../components/ScrollViewWithScrollbar", async () => {
  const { ScrollView } = await import("react-native");
  return { ScrollViewWithScrollbar: ScrollView };
});
vi.mock("../components/LoadingSkeleton", () => ({
  LaterDatesSkeleton: () => <div data-testid="skeleton-later-dates" />,
}));
vi.mock("../hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({ prefs: { density: "cozy", taskColorScheme: "purple" }, ready: true, setPreference: vi.fn() }),
}));

import { TimelineDayCarousel } from "../components/TimelineDayCarousel";
import { DONE_SETTLE_MS } from "../lib/timelineDone";

const TODAY = "2026-07-05";
const TODAY_NOON = new Date(2026, 6, 5, 12);
const TOMORROW = "2026-07-06";
const task = (id: string, deadline: string, title = `Task ${id}`): MobileTask => ({
  _id: id as Id<"tasks">,
  title,
  deadline,
  scheduledAt: 0,
  position: 0,
  updatedAt: 0,
  createdAt: 0,
});

function renderCarousel(
  sections: [string, MobileTask[]][],
  overrides: Partial<React.ComponentProps<typeof TimelineDayCarousel>> = {},
) {
  const props: React.ComponentProps<typeof TimelineDayCarousel> = {
    sections,
    today: TODAY,
    tomorrow: TOMORROW,
    isRefreshing: false,
    tabBarHeight: 60,
    onRefresh: vi.fn(async () => undefined),
    emptyComponent: <div data-testid="empty-state" />,
    ...overrides,
  };
  return { ...render(<TimelineDayCarousel {...props} />), props };
}

const settleOn = (index: number) => {
  expect(flatListState.onMomentumScrollEnd).toBeTypeOf("function");
  act(() => { flatListState.onMomentumScrollEnd!({ nativeEvent: { contentOffset: { x: index * flatListState.snapToInterval } } }); });
};

describe("TimelineDayCarousel", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.useRealTimers(); });

  it("renders direct overdue actions on the first card and omits overdue when count is absent", () => {
    const onTriageOverdue = vi.fn();
    const onCompleteTask = vi.fn();
    const onEditTask = vi.fn();
    const { rerender, props } = renderCarousel(
      [["2026-07-01", [task("od1", "2026-07-01", "Overdue task")]], [TODAY, [task("t1", TODAY)]]],
      { onTriageOverdue, onCompleteTask, onEditTask, overdueCount: 1 },
    );

    const open = screen.getByRole("button", { name: "Open Overdue task" });
    const complete = screen.getByRole("button", { name: "Complete Overdue task" });
    expect(open.contains(complete)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Reschedule Overdue task" }));
    fireEvent.click(screen.getByRole("button", { name: "Today — Overdue task" }));
    expect(onTriageOverdue).toHaveBeenCalledWith("od1", "today");
    fireEvent.click(complete);
    expect(onCompleteTask).toHaveBeenCalledWith("od1");
    fireEvent.click(open);
    expect(onEditTask).toHaveBeenCalledWith(expect.objectContaining({ _id: "od1" }));

    rerender(<TimelineDayCarousel {...props} overdueCount={undefined} />);
    expect(screen.queryByText(/overdue/i)).toBeNull();
    expect(screen.getByText("Task t1")).toBeTruthy();
  });

  it("shows metadata, Today progress across completed deadlines, Done collapse/expand, and reopen", () => {
    const onEditTask = vi.fn();
    const onReopenTask = vi.fn();
    renderCarousel(
      [
        [TODAY, [{ ...task("t1", TODAY, "Write tests"), description: "Cover axis." }]],
        [TOMORROW, [task("t2", TOMORROW, "Plan sprint")]],
      ],
      {
        getGoalName: () => "Ship carousel",
        onCompleteTask: vi.fn(),
        onEditTask,
        onReopenTask,
        completedTasks: [
          task("d1", TODAY, "Done today"),
          task("d2", TOMORROW, "Finished early"),
          task("d3", "2026-06-20", "Finished late"),
          task("d4", TODAY, "Fourth done"),
        ],
      },
    );

    expect(screen.getByText("Cover axis.")).toBeTruthy();
    expect(screen.getAllByText(/Ship carousel/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("4 of 5")).toBeTruthy();
    expect(screen.getAllByText("Done · 4")).toHaveLength(1);
    expect(screen.queryByText("Done today")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show 4 done tasks" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark Done today incomplete" }));
    expect(onReopenTask).toHaveBeenCalledWith("d1");
    fireEvent.click(screen.getByRole("button", { name: "Write tests" }));
    expect(onEditTask).toHaveBeenCalledWith(expect.objectContaining({ _id: "t1" }));
  });

  it("holds locally emptied day through settle transition, while remote clears omit rows immediately", () => {
    vi.useFakeTimers();
    vi.setSystemTime(TODAY_NOON);
    const onReopenTask = vi.fn();
    const first = renderCarousel([[TODAY, [task("t1", TODAY, "Write tests")]]], { onCompleteTask: vi.fn(), onReopenTask });

    fireEvent.click(screen.getByRole("checkbox", { name: "Mark Write tests complete" }));
    first.rerender(<TimelineDayCarousel {...first.props} sections={[]} />);
    expect(screen.getByRole("checkbox", { name: "Mark Write tests incomplete" })).toBeTruthy();
    expect(screen.queryByText("Day clear")).toBeNull();

    act(() => { vi.advanceTimersByTime(DONE_SETTLE_MS); });
    expect(screen.getByText("Day clear")).toBeTruthy();
    expect(screen.getByText("Done · 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark Write tests incomplete" }));
    expect(onReopenTask).toHaveBeenCalledWith("t1");
    first.unmount();

    const remote = renderCarousel([[TODAY, [task("t2", TODAY, "Remote task")]]], { onCompleteTask: vi.fn() });
    remote.rerender(<TimelineDayCarousel {...remote.props} sections={[]} />);
    expect(screen.getByText("Day clear")).toBeTruthy();
    expect(screen.queryByText("Remote task")).toBeNull();
  });

  it("moves settled completion into Done even before live data drops it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(TODAY_NOON);
    renderCarousel([[TODAY, [task("t1", TODAY, "Write tests"), task("t2", TODAY, "Ship it")]]], {
      onCompleteTask: vi.fn(),
      onReopenTask: vi.fn(),
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "Mark Write tests complete" }));
    act(() => { vi.advanceTimersByTime(DONE_SETTLE_MS); });
    expect(screen.getByText("Done · 1")).toBeTruthy();
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Mark Write tests complete" })).toBeNull();
  });

  it("loads later dates on end-of-axis swipe and triggers empty-near-window lookahead", () => {
    const near: [string, MobileTask[]][] = [
      [TODAY, [task("a", TODAY)]],
      [TOMORROW, [task("b", TOMORROW)]],
      ["2026-07-08", [task("c", "2026-07-08")]],
    ];
    const onNeedLaterDates = vi.fn();
    const { rerender, props } = renderCarousel(near, { onNeedLaterDates });
    expect(screen.getByTestId("skeleton-later-dates")).toBeTruthy();

    settleOn(1);
    expect(onNeedLaterDates).not.toHaveBeenCalled();
    settleOn(2);
    expect(onNeedLaterDates).toHaveBeenCalledTimes(1);

    rerender(
      <TimelineDayCarousel
        {...props}
        sections={[...near, ["2026-08-01", [task("later", "2026-08-01", "Later task")]]]}
        onNeedLaterDates={undefined}
      />,
    );
    expect(screen.queryByTestId("skeleton-later-dates")).toBeNull();
    expect(screen.getByText("Later task")).toBeTruthy();

    onNeedLaterDates.mockClear();
    renderCarousel([], { onNeedLaterDates });
    expect(onNeedLaterDates).toHaveBeenCalledTimes(1);
  });
});
