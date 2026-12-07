/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockConfirm, mockGoals } = vi.hoisted(() => ({
  mockConfirm: vi.fn(async () => true),
  mockGoals: [{ id: "goal-systemd", text: "Systemd Manager" }, { id: "goal-pravah", text: "Pravah Mobile Polish" }],
}));

vi.mock("../hooks/useGoals", () => ({ useGoals: () => ({ goals: mockGoals }) }));
vi.mock("../hooks/useGoalMutations", () => ({
  useGoalMutations: () => ({ addGoal: vi.fn(async () => ({ id: "g1", text: "Goal" })), deleteGoal: vi.fn(), setGoalLink: vi.fn(), clearAll: vi.fn() }),
}));
vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => mockConfirm }));
vi.mock("../lib/feedback", () => ({ feedback: { captureSaved: vi.fn() } }));

import { AddTaskSheet, type AddTaskSheetRef } from "../components/AddTaskSheet";
import { createTaskImageCoordinator } from "../lib/taskImageCoordinator";

describe("AddTaskSheet", () => {
  let ref: { current: AddTaskSheetRef | null };
  const onAdd = vi.fn(async () => true);
  const onSheetChange = vi.fn();
  const isValidDeadline = (raw: string) => (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw) ? { error: "Invalid date format" } : { value: raw || undefined });
  const renderSheet = (extra: Partial<React.ComponentProps<typeof AddTaskSheet>> = {}) =>
    render(<AddTaskSheet ref={ref} onAdd={onAdd} isValidDeadline={isValidDeadline} onSheetChange={onSheetChange} {...extra} />);

  beforeEach(() => { vi.clearAllMocks(); mockConfirm.mockResolvedValue(true); ref = { current: null }; });

  it("opens/closes, submits burst tasks on Enter, and finishes cleanly on Done", async () => {
    renderSheet();
    act(() => ref.current?.open());
    expect(onSheetChange).toHaveBeenCalledWith(true);
    expect(screen.getByText("Save & close").parentElement?.getAttribute("aria-disabled")).toBe("true");

    const titleInput = screen.getByLabelText("Task title") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "First thought" } });
    await act(async () => { fireEvent.keyDown(titleInput, { key: "Enter" }); });
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    expect(titleInput.value).toBe("");
    expect(screen.getByText("✓ Saved · 1 captured")).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByText("Done")));
    expect(onSheetChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("modal")).toBeNull();
  });

  it("stages Notes, Today + inline time, Priority, and Goal selection", async () => {
    renderSheet();
    act(() => ref.current?.open());

    fireEvent.change(screen.getByPlaceholderText("Notes (optional)"), { target: { value: "Keep context" } });
    fireEvent.click(screen.getByRole("button", { name: "When, Inbox" }));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    fireEvent.change(screen.getByLabelText("Hour"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Minute"), { target: { value: "37" } });
    fireEvent.click(screen.getByRole("button", { name: "PM" }));
    fireEvent.click(screen.getByRole("button", { name: "Use 4:37 PM" }));

    fireEvent.click(screen.getByRole("button", { name: "Priority, No priority" }));
    fireEvent.click(screen.getByText("P2 · Medium"));

    fireEvent.click(screen.getByRole("button", { name: "Goal, No goal" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search goals" }), { target: { value: "Systemd" } });
    fireEvent.click(screen.getByText("Systemd Manager"));

    fireEvent.change(screen.getByLabelText("Task title"), { target: { value: "Timed task" } });
    await act(async () => fireEvent.click(screen.getByText("Save & close")));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({
      title: "Timed task", description: "Keep context", time: "16:37", priority: "p2", goalId: "goal-systemd",
    }));
  });

  it("claims an image with the task and resets while upload continues", async () => {
    let releaseGrant!: () => void;
    const issueGrant = vi.fn(async () => { await new Promise<void>((r) => { releaseGrant = r; }); return { uploadUrl: "https://provider.invalid/upload", signature: "s", apiKey: "k", signedParameters: {} }; });
    const coordinator = createTaskImageCoordinator({
      createUploadId: () => "upload_one",
      acquireSource: vi.fn(async (kind) => ({ kind, uri: "file:///source.jpg", previewUri: "file:///source.jpg" })),
      normalize: vi.fn(async () => ({ uri: "file:///n.jpg", previewUri: "file:///n.jpg", encodingClass: "jpeg" as const, width: 800, height: 600, bytes: 100 })),
      stage: vi.fn(async () => undefined),
      issueGrant,
      upload: vi.fn(async () => ({ publicId: "opaque", version: 1, signature: "v", resourceType: "image", deliveryType: "authenticated", format: "jpg", width: 800, height: 600, bytes: 100, eager: [] })),
      verify: vi.fn(async () => ({ state: "verifying" as const })),
    });
    renderSheet({ taskImageCoordinator: coordinator });
    act(() => ref.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "Add Task image" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Task image from Photos" }));
    expect(await screen.findByAltText("Selected Task image preview")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Task title"), { target: { value: "Image task" } });
    await act(async () => { fireEvent.keyDown(screen.getByLabelText("Task title"), { key: "Enter" }); });
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ title: "Image task", imageUploadId: "upload_one" }));
    await waitFor(() => expect(issueGrant).toHaveBeenCalledTimes(1));
    releaseGrant();
  });

  it("creates goals with optional first task, keeps draft on failure, and guards dirty dismiss", async () => {
    renderSheet();
    act(() => ref.current?.open("goal"));
    onAdd.mockResolvedValueOnce(false);
    fireEvent.change(screen.getByPlaceholderText("What do you want to achieve?"), { target: { value: "Launch parity" } });
    fireEvent.change(screen.getByPlaceholderText("Add the first task"), { target: { value: "First step" } });
    await act(async () => fireEvent.click(screen.getByText("Create goal")));
    expect(screen.getByTestId("modal")).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByText("Create goal")));
    await waitFor(() => expect(onAdd).toHaveBeenLastCalledWith(expect.objectContaining({ title: "First step", goalId: "g1" })));

    act(() => ref.current?.open());
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.change(screen.getByLabelText("Task title"), { target: { value: "Keep draft" } });
    await act(async () => fireEvent.click(screen.getByLabelText("Dismiss")));
    expect((screen.getByLabelText("Task title") as HTMLInputElement).value).toBe("Keep draft");
  });
});
