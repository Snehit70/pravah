/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { CompletedScreen } from "../screens/CompletedScreen";
import type { MobileTask } from "../components/TaskCard";
import type { Id } from "../../../../convex/_generated/dataModel";

vi.mock("../components/LoadingSkeleton", () => ({
  TaskListSkeleton: ({ variant }: { variant: string }) => React.createElement("div", { "data-testid": `skeleton-${variant}` }),
}));

const sampleTasks: MobileTask[] = [
  { _id: "task1" as Id<"tasks">, title: "Completed Task 1", scheduledAt: 100, completedAt: 1000, priority: "p1", position: 0, updatedAt: 1000, createdAt: 100 },
  { _id: "task2" as Id<"tasks">, title: "Completed Task 2", scheduledAt: 200, completedAt: 2000, priority: "p2", position: 1, updatedAt: 2000, createdAt: 200 },
];

describe("CompletedScreen", () => {
  const renderItem = vi.fn(({ item }: { item: MobileTask }) => React.createElement("div", { key: item._id }, item.title));
  const base = { isRefreshing: false, tabBarHeight: 60, onRefresh: vi.fn(async () => undefined), renderItem };

  it("renders loading skeleton, empty state, and completed tasks", () => {
    const { rerender } = render(<CompletedScreen {...base} tasks={[]} isLoading />);
    expect(screen.getByTestId("skeleton-completed")).toBeTruthy();
    expect(screen.queryByText("A quiet ledger — for now.")).toBeNull();

    rerender(<CompletedScreen {...base} tasks={[]} isLoading={false} />);
    expect(screen.getByText("A quiet ledger — for now.")).toBeTruthy();

    rerender(<CompletedScreen {...base} tasks={sampleTasks} isLoading={false} />);
    expect(screen.getByText("Completed Task 1")).toBeTruthy();
    expect(screen.getByText("Completed Task 2")).toBeTruthy();
  });
});
