/** @vitest-environment happy-dom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const goalMutations = {
  createGoal: vi.fn(),
  updateGoal: vi.fn(),
  deleteGoal: vi.fn(),
  settleGoal: vi.fn(),
  reopenGoal: vi.fn(),
  setGoalLink: vi.fn(),
};
const goals: Array<Record<string, unknown>> = [
  { id: "g1", text: "Mad 2 project", description: "Mad 2 college project", priority: "p1", createdAt: 1 },
  { id: "g2", text: "Kairo tool-calling rebuild", createdAt: 2 },
];

vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => vi.fn(async () => true) }));
vi.mock("../hooks/useGoalMutations", () => ({ useGoalMutations: () => goalMutations }));
vi.mock("../hooks/useGoals", () => ({
  useGoals: () => ({ goals, isHydrated: true }),
  useGoalLinks: () => ({ t1: "g1", t2: "g1", t3: "g1", t4: "g1" }),
}));

import { GoalsScreen } from "../screens/GoalsScreen";

const task = (id: string, completed: boolean, deadline?: string, priority?: "p1" | "p2" | "p3") => ({
  _id: id, title: `Task ${id}`, deadline, priority, scheduledAt: 0, completedAt: completed ? 1 : undefined, position: 0, updatedAt: 1, createdAt: 1,
});
const tasks = [task("t1", true, undefined, "p2"), task("t2", false, "2000-02-03", "p3"), task("t3", false, undefined, "p1"), task("t4", false, "2999-05-06", "p1")] as never;
const openG1 = () => fireEvent.click(screen.getByLabelText("Goal: Mad 2 project. Priority P1. 1 of 4 done. Open goal details."));

describe("GoalsScreen & GoalDetailSheet", () => {
  it("uses server progress summaries over stale local tasks and searches titles/notes", () => {
    const { rerender } = render(<GoalsScreen tabBarHeight={0} tasks={[]} progressSummary={{ g1: { total: 230, done: 83 } }} />);
    expect(screen.getByText("83 of 230 done")).toBeTruthy();

    rerender(<GoalsScreen tabBarHeight={0} tasks={tasks} progressSummary={{}} />);
    expect(screen.queryByText("1 of 4 done")).toBeNull();

    rerender(<GoalsScreen tabBarHeight={0} tasks={tasks} />);
    const search = screen.getByLabelText("Search goals");
    fireEvent.change(search, { target: { value: "college" } });
    expect(screen.getByText("Mad 2 project")).toBeTruthy();
    expect(screen.queryByText("Kairo tool-calling rebuild")).toBeNull();
    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("No matching goals")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Clear goal search"));
    expect(screen.getByText("Kairo tool-calling rebuild")).toBeTruthy();
  });

  it("orders groups in detail sheet, separates Done tab, and wires add/settings/open actions", () => {
    const onCreateTaskForGoal = vi.fn();
    const onOpenTask = vi.fn();
    render(<GoalsScreen tabBarHeight={0} tasks={tasks} onCreateTaskForGoal={onCreateTaskForGoal} onOpenTask={onOpenTask} onScheduleToDate={vi.fn()} />);
    openG1();

    const text = document.body.textContent ?? "";
    expect(text.indexOf("Task t4")).toBeLessThan(text.indexOf("Task t2"));
    expect(text.indexOf("Task t2")).toBeLessThan(text.indexOf("Task t3"));
    expect(screen.queryByText("Task t1")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Done 1" }));
    expect(screen.getByText("Task t1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open 3" }));

    fireEvent.click(screen.getByText("Task t3"));
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ _id: "t3" }));
    fireEvent.click(screen.getByLabelText("Add task to Mad 2 project"));
    expect(onCreateTaskForGoal).toHaveBeenCalledWith("g1");

    expect(screen.queryByLabelText(/^Delete goal/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Goal settings"));
    expect(screen.getByLabelText("Delete goal Mad 2 project")).toBeTruthy();
  });

  it("sinks settled goals and supports settle/reopen transitions", async () => {
    goals.unshift({ id: "g0", text: "Old launch", createdAt: 0, completedAt: Date.UTC(2026, 0, 15, 12) });
    try {
      render(<GoalsScreen tabBarHeight={0} tasks={tasks} />);
      expect(screen.getByText("2 active · 1 settled")).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /^Goal:/ }).map((r) => r.getAttribute("aria-label")).at(-1)).toContain("Old launch");

      openG1();
      fireEvent.click(screen.getByLabelText("Mark goal Mad 2 project as done"));
      await waitFor(() => expect(goalMutations.settleGoal).toHaveBeenCalledWith("g1"));

      fireEvent.click(screen.getByLabelText("Back to goals"));
      fireEvent.click(screen.getByLabelText("Goal: Old launch. Settled. Open goal details."));
      fireEvent.click(screen.getByLabelText("Reopen goal Old launch"));
      await waitFor(() => expect(goalMutations.reopenGoal).toHaveBeenCalledWith("g0"));
    } finally {
      goals.shift();
    }
  });
});
