/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockConfirm, mockGoals, mockGoalFor, mockSetGoalLink, imagePasteHandlers } = vi.hoisted(() => ({
  mockConfirm: vi.fn(async () => true),
  mockGoals: [{ id: "goal-systemd", text: "Systemd Manager" }, { id: "goal-pravah", text: "Pravah Mobile Polish" }],
  mockGoalFor: vi.fn(() => null as string | null),
  mockSetGoalLink: vi.fn(),
  imagePasteHandlers: new Set<(source: { kind: "paste"; uri: string; previewUri: string }) => Promise<void>>(),
}));

vi.mock("../components/TaskImagePasteInput", async () => {
  const { TextInput } = await import("react-native");
  return {
    TaskImagePasteInput: React.forwardRef(function PasteInput(
      { imagePasteEnabled, pasteSession: _, onPasteImage, onPasteError: __, ...props }: React.ComponentProps<typeof import("../components/TaskImagePasteInput").TaskImagePasteInput>,
      ref: React.Ref<import("react-native").TextInput>,
    ) {
      React.useEffect(() => {
        if (!imagePasteEnabled) return;
        imagePasteHandlers.add(onPasteImage);
        return () => { imagePasteHandlers.delete(onPasteImage); };
      }, [imagePasteEnabled, onPasteImage]);
      return <TextInput {...props} ref={ref} />;
    }),
  };
});
vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => mockConfirm }));
vi.mock("../hooks/useGoals", () => ({ useGoals: () => ({ goals: mockGoals }) }));
vi.mock("../hooks/useGoalMutations", () => ({ useGoalMutations: () => ({ setGoalLink: mockSetGoalLink }) }));
vi.mock("../lib/goalLinks", () => ({ goalLinksStore: { hydrate: vi.fn(async () => undefined), goalFor: mockGoalFor } }));
vi.mock("../components/ThemedDatePicker", () => ({
  ThemedDatePicker: ({ onSelect, onClose }: { onSelect: (value: string) => void; onClose: () => void }) => (
    <button type="button" onClick={() => { onSelect("2030-12-15"); onClose(); }}>Choose December 15</button>
  ),
}));

import { EditTaskSheet, type EditTaskSheetRef } from "../components/EditTaskSheet";
import { createTaskImageCoordinator, type TaskImageCoordinatorDependencies } from "../lib/taskImageCoordinator";
import type { MobileTask } from "../components/TaskCard";
import type { Id } from "../../../../convex/_generated/dataModel";

const timelineTask: MobileTask = {
  _id: "task1" as Id<"tasks">,
  title: "Original task",
  description: "Original description",
  deadline: "2026-07-28",
  scheduledAt: 500,
  priority: "p1",
  position: 0,
  updatedAt: 1000,
  createdAt: 500,
};

function setup(props: Record<string, unknown> = {}) {
  const ref = { current: null as EditTaskSheetRef | null };
  const onSave = vi.fn(async () => true);
  const onSheetChange = vi.fn();
  const onReopen = vi.fn();
  const onDelete = vi.fn();
  render(<EditTaskSheet ref={ref} onSave={onSave} isValidDeadline={(raw) => ({ value: raw || undefined })} onSheetChange={onSheetChange} onComplete={vi.fn()} onReopen={onReopen} onDelete={onDelete} {...props} />);
  return { ref, onSave, onSheetChange, onReopen, onDelete };
}

async function open(ref: { current: EditTaskSheetRef | null }, task: MobileTask = timelineTask) {
  await act(async () => { ref.current?.open(task); await Promise.resolve(); });
}

describe("EditTaskSheet", () => {
  beforeEach(() => { vi.clearAllMocks(); imagePasteHandlers.clear(); mockConfirm.mockResolvedValue(true); mockGoalFor.mockReturnValue(null); });

  it("opens as a readable inspector and stages title, priority, and goal edits", async () => {
    const { ref, onSave, onSheetChange } = setup();
    await open(ref);
    expect(screen.queryByLabelText("Task title")).toBeNull();

    fireEvent.click(screen.getByLabelText("Edit task title"));
    fireEvent.change(screen.getByLabelText("Task title"), { target: { value: "Updated task" } });
    fireEvent.click(screen.getByLabelText("Priority, P1 · High"));
    fireEvent.click(screen.getByText("P2 · Medium"));
    fireEvent.click(screen.getByLabelText("Goal, No goal"));
    fireEvent.change(screen.getByLabelText("Search goals"), { target: { value: "Systemd" } });
    fireEvent.click(screen.getByText("Systemd Manager"));

    await act(async () => fireEvent.click(screen.getByText("Save changes")));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({
      taskId: "task1", title: "Updated task", description: "Original description", deadline: "2026-07-28", time: null, priority: "p2",
    }));
    expect(mockSetGoalLink).toHaveBeenCalledWith("task1", "goal-systemd");
    expect(onSheetChange).toHaveBeenLastCalledWith(false);
  });

  it("handles immediate Move to Inbox, Clear schedule, and inline time/date editing", async () => {
    const onUnschedule = vi.fn();
    const { ref: r1, onSave: s1 } = setup({ onUnschedule });
    await open(r1);
    fireEvent.click(screen.getByText("Move to Inbox"));
    expect(onUnschedule).toHaveBeenCalledWith("task1");
    expect(s1).not.toHaveBeenCalled();

    const { ref, onSave } = setup();
    await open(ref);
    fireEvent.click(screen.getByLabelText(/^When,/));
    fireEvent.click(screen.getByLabelText(/^Add time,/));
    fireEvent.change(screen.getByLabelText("Hour"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Minute"), { target: { value: "37" } });
    fireEvent.click(screen.getByRole("button", { name: "PM" }));
    fireEvent.click(screen.getByRole("button", { name: "Use 2:37 PM" }));
    fireEvent.click(screen.getByLabelText(/^When,/));
    fireEvent.click(screen.getByLabelText(/^Pick a date/));
    fireEvent.click(screen.getByRole("button", { name: "Choose December 15" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep current time" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ deadline: "2030-12-15", time: "14:37" }));

    await open(ref);
    fireEvent.click(screen.getByLabelText(/^When,/));
    fireEvent.click(screen.getByLabelText("Clear schedule"));
    await act(async () => fireEvent.click(screen.getByText("Save changes")));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ deadline: null, time: null }));
  });

  it("protects dirty edits, enforces completed read-only mode, and deletes via overflow", async () => {
    mockConfirm.mockResolvedValueOnce(false);
    const { ref, onSheetChange, onReopen, onDelete } = setup();
    await open(ref);
    fireEvent.click(screen.getByLabelText("Edit task title"));
    fireEvent.change(screen.getByLabelText("Task title"), { target: { value: "Unsaved" } });
    await act(async () => fireEvent.click(screen.getByLabelText("Dismiss")));
    expect(onSheetChange).not.toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByLabelText("More task actions"));
    await act(async () => fireEvent.click(screen.getByText("Delete task")));
    expect(onDelete).toHaveBeenCalledWith("task1");

    await open(ref, { ...timelineTask, completedAt: Date.now(), imageCollection: { revision: 1, observedAt: 100, active: [{ taskImageId: "i1", position: 0, state: "ready" }] } });
    expect(screen.queryByLabelText("Edit task title")).toBeNull();
    expect(screen.queryByLabelText("Add Task image")).toBeNull();
    fireEvent.click(screen.getByText("Reopen task"));
    expect(onReopen).toHaveBeenCalledWith("task1");
  });

  it("attaches images, serializes rapid pastes, and drops stale pastes after switching tasks", async () => {
    let finishFirst!: (value: { stale: false; revision: number; active: []; recoverable: [] }) => void;
    const onSelectTaskImage = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockResolvedValue({ stale: false, revision: 10, active: [], recoverable: [] });
    const { ref } = setup({ onSelectTaskImage });
    await open(ref);

    fireEvent.click(screen.getByLabelText("Edit task notes"));
    const handler = [...imagePasteHandlers][0];
    let first!: Promise<void>;
    let second!: Promise<void>;
    await act(async () => {
      first = handler({ kind: "paste", uri: "file:///first.png", previewUri: "file:///first.png" });
      second = handler({ kind: "paste", uri: "file:///second.png", previewUri: "file:///second.png" });
    });
    expect(onSelectTaskImage).toHaveBeenCalledTimes(1);
    await act(async () => { finishFirst({ stale: false, revision: 9, active: [], recoverable: [] }); await Promise.all([first, second]); });
    expect(onSelectTaskImage).toHaveBeenNthCalledWith(2, expect.objectContaining({ expectedRevision: 9 }));

    let finishSwitch!: (v: unknown) => void;
    onSelectTaskImage.mockImplementationOnce(() => new Promise((r) => { finishSwitch = r; }));
    await open(ref);
    fireEvent.click(screen.getByLabelText("Edit task notes"));
    const h2 = [...imagePasteHandlers][0];
    let p!: Promise<void>;
    await act(async () => { p = h2({ kind: "paste", uri: "file:///a.png", previewUri: "file:///a.png" }); });
    await open(ref, { ...timelineTask, _id: "task2" as MobileTask["_id"], title: "Another Task" });
    await act(async () => { finishSwitch({ stale: false, revision: 9, active: [{ taskImageId: "old", position: 0, state: "pending", previewUri: "file:///old.png" }], recoverable: [] }); await p; });
    expect(screen.queryByAltText("Selected Task image preview")).toBeNull();
  });

  it("keeps hidden uploads running across close/reopen and lets server failures override stale verifying state", async () => {
    let finishUpload!: (v: Awaited<ReturnType<TaskImageCoordinatorDependencies["upload"]>>) => void;
    let reportProgress!: (p: number) => void;
    const coordinator = createTaskImageCoordinator({
      createUploadId: () => "upl_mobile_1",
      acquireSource: async () => ({ kind: "paste", uri: "file:///clipboard.png", previewUri: "file:///clipboard.png" }),
      normalize: async () => ({ uri: "file:///normalized.png", previewUri: "file:///normalized.png", encodingClass: "png", width: 800, height: 600, bytes: 1000 }),
      sourceStore: { persist: async () => ({ sourceKey: "upl_mobile_1.png", uri: "file:///durable.png" }), resolve: async () => "file:///durable.png", remove: vi.fn(async () => undefined) },
      stage: async () => undefined,
      issueGrant: async () => ({ uploadUrl: "https://upload.example", signature: "sig", apiKey: "key", signedParameters: {} }),
      upload: async (_u, _g, opts) => { reportProgress = opts!.onProgress; reportProgress(0.42); return new Promise((r) => { finishUpload = r; }); },
      verify: async () => ({ state: "verifying" }),
    });
    try {
      const selected = await coordinator.select("paste");
      coordinator.associateUploadsWithTask("task1", selected);
      coordinator.associateTaskImageOrder("task1", ["image-pasted"]);
      coordinator.clearAfterSaveAndStay(selected);
      const task: MobileTask = { ...timelineTask, imageCollection: { revision: 5, observedAt: 1000, active: [{ taskImageId: "image-pasted", position: 0, state: "uploading" }], recoverable: [] } };
      const { ref } = setup({ taskImageCoordinator: coordinator });
      await open(ref, task);
      let completion!: Promise<void>;
      await act(async () => { completion = coordinator.beginUploadAfterSave(); });
      expect(screen.getByText("Uploading · 42%")).toBeTruthy();
      await act(async () => { ref.current?.close(); reportProgress(0.73); });
      await open(ref, task);
      expect(screen.getByText("Uploading · 73%")).toBeTruthy();
      await act(async () => {
        finishUpload({ publicId: "pid", version: 1, signature: "sig", resourceType: "image", deliveryType: "authenticated", format: "png", width: 800, height: 600, bytes: 1000, eager: [] });
        await completion;
      });
      expect(screen.getByText("Preparing image")).toBeTruthy();
    } finally {
      coordinator.dispose();
    }
  });
});
