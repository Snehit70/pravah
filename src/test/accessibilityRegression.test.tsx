/** @vitest-environment happy-dom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { QuickAdd } from "../components/QuickAdd";
import { TaskPopup } from "../components/TaskPopup";
import { renderWithProviders } from "./renderWithProviders";

const mutationSpy = vi.fn().mockResolvedValue(undefined);
vi.mock("convex/react", () => ({ useQuery: () => undefined, useMutation: () => mutationSpy }));
vi.mock("../../convex/_generated/api", () => ({
  api: {
    tasks: Object.fromEntries(["addTask", "updateTask", "completeTask", "reopenTask", "moveTask", "unscheduleTask", "softDeleteTask", "restoreTask"].map((k) => [k, `tasks.${k}`])),
    goals: { list: "goals.list", listLinks: "goals.listLinks", setLink: "goals.setLink" },
  },
}));

describe("accessibility regressions", () => {
  beforeEach(() => { mutationSpy.mockClear(); mutationSpy.mockResolvedValue(undefined); });

  it("focuses QuickAdd on open, supports Escape close, and submits trimmed timed tasks", async () => {
    const onClose = vi.fn();
    const first = renderWithProviders(<QuickAdd onClose={onClose} />);
    const input = screen.getByPlaceholderText("What needs doing?");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    first.unmount();

    renderWithProviders(<QuickAdd onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText("What needs doing?"), { target: { value: "  Timed task  " } });
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    fireEvent.change(screen.getByLabelText("Task time"), { target: { value: "09:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    await waitFor(() => expect(mutationSpy).toHaveBeenCalledWith(expect.objectContaining({
      title: "Timed task", deadline: expect.any(String), time: "09:30",
    })));
  });

  it("announces task completion from TaskPopup mutations", async () => {
    const onClose = vi.fn();
    renderWithProviders(
      <TaskPopup task={{ _id: "t1" as Id<"tasks">, title: "A11y Task", position: 0, scheduledAt: 1, createdBy: "user", createdAt: 1, updatedAt: 1 }} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Complete" }));
    await waitFor(() => expect(mutationSpy).toHaveBeenCalledWith({ taskId: "t1" }));
    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Task completed!"));
  });
});
