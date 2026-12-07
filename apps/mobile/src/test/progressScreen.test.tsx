/** @vitest-environment happy-dom */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const goalsMock = {
  goals: [] as Array<{ id: string; text: string; deadline?: string }>,
  links: {} as Record<string, string>,
};
vi.mock("../hooks/useGoals", () => ({
  useGoals: () => ({ goals: goalsMock.goals, isHydrated: true }),
  useGoalLinks: () => goalsMock.links,
}));

import { InsightsScreen } from "../screens/InsightsScreen";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { MobileTask } from "../components/TaskCard";

const task = (id: string, title: string, completedAt?: number): MobileTask => ({
  _id: id as Id<"tasks">,
  title,
  scheduledAt: 1,
  completedAt,
  position: 0,
  updatedAt: completedAt ?? 1,
  createdAt: 1,
});

const renderScreen = (completed: MobileTask[], extra: Partial<React.ComponentProps<typeof InsightsScreen>> = {}) =>
  render(
    <InsightsScreen
      tasks={completed}
      completedTasks={completed}
      isLoading={false}
      isRefreshing={false}
      tabBarHeight={60}
      onRefresh={vi.fn(async () => undefined)}
      renderCompletedTaskItem={({ item }) => <span>{item.title}</span>}
      {...extra}
    />,
  );

describe("Progress screen", () => {
  afterEach(() => { goalsMock.goals = []; goalsMock.links = {}; });

  const completed = [
    task("one", "Ship redesign", Date.now()),
    task("two", "Write release notes", Date.now() - 1000),
    task("three", "Review feedback", Date.now() - 3_600_000),
  ];

  it("handles loading, empty history, and loaded analytics sections", async () => {
    const { rerender } = render(
      <InsightsScreen tasks={[task("active", "Open")]} completedTasks={[]} isLoading isRefreshing={false} tabBarHeight={60} onRefresh={vi.fn(async () => undefined)} renderCompletedTaskItem={({ item }) => <span>{item.title}</span>} />,
    );
    expect(screen.getByText("Loading Progress")).toBeTruthy();

    rerender(<InsightsScreen tasks={[task("active", "Open")]} completedTasks={[]} isLoading={false} isRefreshing={false} tabBarHeight={60} onRefresh={vi.fn(async () => undefined)} renderCompletedTaskItem={({ item }) => <span>{item.title}</span>} />);
    expect(screen.getByText("No progress yet.")).toBeTruthy();

    rerender(<InsightsScreen tasks={completed} completedTasks={completed} isLoading={false} isRefreshing={false} tabBarHeight={60} onRefresh={vi.fn(async () => undefined)} renderCompletedTaskItem={({ item }) => <span>{item.title}</span>} />);
    expect(screen.getByText("Recent momentum")).toBeTruthy();
    expect(await screen.findByText("Journey")).toBeTruthy();
    expect(screen.getByText("Rhythm")).toBeTruthy();
  });

  it("switches rolling range, rhythm metric, and persistent chart shape", async () => {
    renderScreen(completed);
    fireEvent.click(screen.getByRole("button", { name: /show last 7 days/i }));
    expect(screen.getByText("vs previous 7 days")).toBeTruthy();
    expect(screen.getByLabelText(/tasks completed last 7 days/i)).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: /show as a line/i }));
    fireEvent.click(screen.getByRole("button", { name: "Focus by hour" }));
    expect(screen.getByRole("button", { name: "Focus by hour" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "When you finish" }));
    expect(screen.getByRole("button", { name: /show as a line/i }).getAttribute("aria-selected")).toBe("true");
  });

  it("filters searchable completion history by text and day windows", () => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    renderScreen([
      task("today", "Finished today", Date.now()),
      task("yesterday", "Finished yesterday", startOfToday.getTime() - 1),
      task("older", "Finished earlier", startOfToday.getTime() - 8 * 86_400_000),
    ]);

    fireEvent.click(screen.getByRole("button", { name: /view completion history/i }));
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    expect(screen.getByText("Finished today")).toBeTruthy();
    expect(screen.queryByText("Finished earlier")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Yesterday" }));
    expect(screen.getByText("Finished yesterday")).toBeTruthy();
    expect(screen.queryByText("Finished today")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByPlaceholderText("Search completed tasks"), { target: { value: "yesterday" } });
    expect(screen.getByText("Finished yesterday")).toBeTruthy();
    expect(screen.queryByText("Finished earlier")).toBeNull();
  });

  it("drills down to a goal row and Goals overflow", () => {
    goalsMock.goals = Array.from({ length: 7 }, (_, i) => ({ id: `goal-${i}`, text: `Goal ${i}`, ...(i === 0 ? { deadline: "2000-01-01" } : {}) }));
    const tasks = goalsMock.goals.flatMap((g) => [task(`${g.id}-done`, `${g.text} done`, Date.now()), task(`${g.id}-open`, `${g.text} open`)]);
    goalsMock.links = Object.fromEntries(tasks.map((t) => [String(t._id), String(t._id).replace(/-(done|open)$/, "")]));
    const onOpenGoal = vi.fn();
    const onOpenGoals = vi.fn();
    renderScreen(tasks, { onOpenGoal, onOpenGoals });

    fireEvent.click(screen.getByRole("button", { name: /^Goal 0, 1 of 2 tasks done, overdue/ }));
    expect(onOpenGoal).toHaveBeenCalledWith("goal-0");
    fireEvent.click(screen.getByRole("button", { name: /1 more goal\. Open Goals\./ }));
    expect(onOpenGoals).toHaveBeenCalled();
  });
});
