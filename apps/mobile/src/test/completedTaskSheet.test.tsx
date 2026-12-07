/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConfirm = vi.fn(async () => true);
vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => mockConfirm }));

import { CompletedTaskSheet } from "../components/CompletedTaskSheet";
import type { MobileTask } from "../components/TaskCard";
import type { Id } from "../../../../convex/_generated/dataModel";

const task: MobileTask = {
  _id: "task-1" as Id<"tasks">,
  title: "Ship redesign",
  description: "Polish Progress parity",
  deadline: "2026-07-02",
  time: "09:00",
  scheduledAt: 10,
  completedAt: 20,
  priority: "p1",
  position: 0,
  updatedAt: 20,
  createdAt: 1,
};

describe("CompletedTaskSheet", () => {
  beforeEach(() => { vi.clearAllMocks(); mockConfirm.mockResolvedValue(true); });

  it("renders read-only inspector, reopens, and routes overflow goal/delete with confirm", async () => {
    const onDelete = vi.fn();
    const onReopen = vi.fn();
    const onViewGoal = vi.fn();
    render(<CompletedTaskSheet task={task} linkedGoalName="Mobile parity" onClose={vi.fn()} onDelete={onDelete} onReopen={onReopen} onViewGoal={onViewGoal} />);

    expect(screen.getByText("Mobile parity")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /delete ship redesign/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /reopen ship redesign/i }));
    expect(onReopen).toHaveBeenCalledWith("task-1");

    fireEvent.click(screen.getByLabelText("More task actions"));
    fireEvent.click(screen.getByText("View linked Goal"));
    expect(onViewGoal).toHaveBeenCalledTimes(1);

    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByLabelText("More task actions"));
    await act(async () => fireEvent.click(screen.getByText("Delete task")));
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("More task actions"));
    await act(async () => fireEvent.click(screen.getByText("Delete task")));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith("task-1"));
  });
});
