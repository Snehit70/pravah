/** @vitest-environment happy-dom */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineTaskRow } from "../components/TimelineTaskRow";
import type { MobileTask } from "../components/TaskCard";
import type { Id } from "../../../../convex/_generated/dataModel";

const task: MobileTask = {
  _id: "task1" as Id<"tasks">,
  title: "Java Quiz 1",
  deadline: "2026-05-04",
  time: "09:00",
  scheduledAt: 500,
  priority: "p1",
  position: 0,
  updatedAt: 1000,
  createdAt: 500,
};

describe("TimelineTaskRow", () => {
  const handlers = { onPress: vi.fn(), onLongPress: vi.fn(), onToggleSelect: vi.fn(), onComplete: vi.fn() };
  beforeEach(() => vi.clearAllMocks());

  it("renders metadata pills and omits absent optional metadata", () => {
    const { rerender } = render(<TimelineTaskRow {...handlers} task={task} goalName="Java" selectMode={false} selected={false} />);
    expect(screen.getByText("9:00 AM")).toBeTruthy();
    expect(screen.getByText("Java")).toBeTruthy();
    expect(screen.getByText("P1")).toBeTruthy();

    rerender(<TimelineTaskRow {...handlers} task={{ ...task, time: undefined, priority: undefined }} selectMode={false} selected={false} />);
    expect(screen.queryByText("9:00 AM")).toBeNull();
    expect(screen.queryByText("P1")).toBeNull();
  });

  it("routes tap, long-press, complete checkbox, and select mode without propagation", () => {
    const { rerender } = render(<TimelineTaskRow {...handlers} task={task} selectMode={false} selected={false} />);
    const row = screen.getByRole("button", { name: "Java Quiz 1" });
    fireEvent.click(row);
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark Java Quiz 1 complete" }));
    expect(handlers.onPress).toHaveBeenCalledTimes(1);
    expect(handlers.onLongPress).toHaveBeenCalledTimes(1);
    expect(handlers.onComplete).toHaveBeenCalledTimes(1);

    rerender(<TimelineTaskRow {...handlers} task={task} selectMode selected />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Java Quiz 1" }));
    expect(handlers.onToggleSelect).toHaveBeenCalledTimes(1);
    expect(handlers.onPress).toHaveBeenCalledTimes(1);
  });
});
