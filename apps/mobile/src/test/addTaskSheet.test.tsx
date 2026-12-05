/** @vitest-environment happy-dom */
/**
 * AddTaskSheet tests
 *
 * Strategy: mock RN primitives and test form interactions, validation,
 * and task creation flow.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockConfirm, mockGoals } = vi.hoisted(() => ({
  mockConfirm: vi.fn(async () => true),
  mockGoals: [
    { id: "goal-systemd", text: "Systemd Manager" },
    { id: "goal-pravah", text: "Pravah Mobile Polish" },
  ],
}));

// ─── react-native mock ────────────────────────────────────────────────────────
vi.mock("../components/ScrollViewWithScrollbar", async () => {
  const { ScrollView } = await import("react-native");
  return {
    ScrollViewWithScrollbar: React.forwardRef(function MockScrollbar(
      props: React.ComponentProps<typeof ScrollView>,
      ref,
    ) {
      React.useImperativeHandle(ref, () => ({ scrollToEnd: () => undefined }));
      return <ScrollView {...props} />;
    }),
  };
});

vi.mock("react-native", () => {
  type AnyProps = Record<string, unknown> & { children?: React.ReactNode };
  const View = ({ children, ...rest }: AnyProps) => {
    const { style: _, ...safe } = rest;
    return React.createElement("div", safe, children);
  };
  const Text = ({ children, ...rest }: AnyProps) => {
    const { style: _, ...safe } = rest;
    return React.createElement("span", safe, children);
  };
  const Pressable = ({ children, ...rest }: AnyProps) => {
    const {
      onPress,
      style: _,
      hitSlop: __,
      disabled,
      accessibilityLabel,
      accessibilityRole: ___,
      ...safe
    } = rest as {
      onPress?: () => void;
      hitSlop?: unknown;
      disabled?: boolean;
      accessibilityLabel?: string;
      accessibilityRole?: string;
    } & AnyProps;
    const resolved =
      typeof children === "function"
        ? (children as (s: { pressed: boolean }) => React.ReactNode)({ pressed: false })
        : children;
    return React.createElement(
      "button",
      { ...safe, onClick: onPress, type: "button", disabled: disabled ?? false, "aria-label": accessibilityLabel },
      resolved,
    );
  };
  const TextInput = ({
    value,
    onChangeText,
    onSubmitEditing,
    placeholder,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (v: string) => void;
    onSubmitEditing?: () => void;
    placeholder?: string;
    accessibilityLabel?: string;
    [key: string]: unknown;
  }) =>
    React.createElement("input", {
      value: value ?? "",
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(e.target.value),
      onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") onSubmitEditing?.();
      },
      placeholder,
      "aria-label": accessibilityLabel,
      "data-testid":
        placeholder === "What needs to be done?"
          ? "title-input"
          : placeholder === "Notes (optional)"
          ? "description-input"
          : undefined,
    });
  const ScrollView = ({ children, ...rest }: AnyProps) => {
    const { style: _, contentContainerStyle: __, ...safe } = rest;
    return React.createElement("div", safe, children);
  };
  const Modal = ({
    children,
    visible,
  }: {
    children?: React.ReactNode;
    visible?: boolean;
    [key: string]: unknown;
  }) => (visible ? React.createElement("div", { "data-testid": "modal" }, children) : null);
  const Keyboard = { dismiss: vi.fn() };
  const Platform = { OS: "android" };
  return {
    View,
    Text,
    Pressable,
    TextInput,
    ScrollView,
    Modal,
    Keyboard,
    Platform,
    StyleSheet: {
      create: <T,>(s: T) => s,
      hairlineWidth: 0.5,
      absoluteFill: {},
    },
  };
});

vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardState: () => false,
  KeyboardAvoidingView: ({ children }: { children?: React.ReactNode; [key: string]: unknown }) =>
    React.createElement("div", {}, children),
}));

// ─── react-native-reanimated mock ─────────────────────────────────────────────
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children }: { children?: React.ReactNode; [key: string]: unknown }) =>
      React.createElement("div", {}, children),
    Text: ({ children }: { children?: React.ReactNode; [key: string]: unknown }) =>
      React.createElement("span", {}, children),
  },
  FadeIn: { duration: () => undefined },
  FadeOut: { duration: () => undefined },
  useSharedValue: <T,>(initial: T) => {
    let value = initial;
    return {
      value: initial,
      get: () => value,
      set: (next: T) => {
        value = next;
      },
    };
  },
  useAnimatedStyle: () => ({}),
  withSpring: <T,>(v: T) => v,
  withTiming: <T,>(v: T) => v,
  runOnJS: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

// ─── react-native-gesture-handler mock ────────────────────────────────────────
vi.mock("react-native-gesture-handler", () => {
  const chainablePan = () => {
    const gesture: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of ["activeOffsetY", "failOffsetX", "activeOffsetX", "failOffsetY", "onStart", "onUpdate", "onEnd", "runOnJS"]) {
      gesture[method] = () => gesture;
    }
    return gesture;
  };
  return {
    Gesture: { Pan: chainablePan, Tap: chainablePan, Race: (...gestures: unknown[]) => gestures[0] },
    GestureDetector: ({ children }: { children?: React.ReactNode; [key: string]: unknown }) =>
      React.createElement(React.Fragment, {}, children),
    GestureHandlerRootView: ({ children }: { children?: React.ReactNode; [key: string]: unknown }) =>
      React.createElement("div", {}, children),
  };
});

// ─── expo-linear-gradient mock ────────────────────────────────────────────────
vi.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: { children?: React.ReactNode; [key: string]: unknown }) =>
    React.createElement("div", {}, children),
}));

// ─── expo-haptics mock ────────────────────────────────────────────────────────
// A local vi.mock replaces the whole module, shadowing the wider mock in
// setup.ts — so anything the component calls has to be declared here too.
// haptic.selection() calls selectionAsync, which the workbench controls use.
vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(async () => undefined),
  notificationAsync: vi.fn(async () => undefined),
  selectionAsync: vi.fn(async () => undefined),
  ImpactFeedbackStyle: { Light: "light", Medium: "medium" },
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));

// ─── expo-blur mock ───────────────────────────────────────────────────────────
vi.mock("expo-blur", () => ({
  BlurView: ({ children }: { children?: React.ReactNode; [key: string]: unknown }) =>
    React.createElement("div", { "data-testid": "blur-view" }, children),
}));

vi.mock("expo-image", () => ({
  Image: ({ source, accessibilityLabel }: { source?: { uri?: string }; accessibilityLabel?: string }) =>
    React.createElement("img", { src: source?.uri, alt: accessibilityLabel }),
}));

// ─── theme tokens mock ────────────────────────────────────────────────────────
vi.mock("../theme/tokens", () => ({
  colors: {
    accent: "#06f",
    accentSoft: "#003",
    accentDim: "#002",
    accentGlow: "#036",
    bg: "#000",
    bgCard: "#111",
    bgFloating: "#111",
    bgInput: "#222",
    border: "#333",
    borderSubtle: "#444",
    textPrimary: "#fff",
    textSecondary: "#ccc",
    textMuted: "#999",
    textInverse: "#000",
    error: "#f00",
    warning: "#fa0",
    priorityP1: "#a00",
    priorityP2: "#b60",
    priorityP3: "#666",
  },
  fonts: { sans: "sans", sansSemibold: "sans-semibold", sansBold: "sans-bold" },
  radii: { md: 8, lg: 12, xl: 16, full: 9999 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
  typography: { title: {}, bodyMd: {}, bodyLg: {}, headline: {}, micro: {} },
}));

// ─── TaskMetaFields mock ──────────────────────────────────────────────────────
vi.mock("../components/TaskMetaFields", () => ({
  TaskMetaFields: ({
    deadline,
    priority,
    onDeadlineChange,
    onPriorityChange,
  }: {
    deadline: string;
    priority?: string;
    onDeadlineChange: (v: string) => void;
    onPriorityChange: (v: string | undefined) => void;
    [key: string]: unknown;
  }) =>
    React.createElement(
      "div",
      { "data-testid": "task-meta-fields" },
      React.createElement("input", {
        value: deadline,
        onChange: (e: React.ChangeEvent<HTMLInputElement>) => onDeadlineChange(e.target.value),
        placeholder: "Deadline",
        "data-testid": "deadline-input",
      }),
      React.createElement("input", {
        value: priority ?? "",
        onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
          onPriorityChange(e.target.value || undefined),
        placeholder: "Priority",
        "data-testid": "priority-input",
      })
    ),
}));

vi.mock("../components/SearchField", () => ({
  SearchField: ({
    value,
    onChangeText,
    placeholder,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (value: string) => void;
    placeholder?: string;
    accessibilityLabel?: string;
  }) =>
    React.createElement("input", {
      value: value ?? "",
      placeholder,
      "aria-label": accessibilityLabel,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.target.value),
    }),
}));

vi.mock("../hooks/useGoals", () => ({
  useGoals: () => ({ goals: mockGoals }),
}));

// ─── useGoalMutations mock ────────────────────────────────────────────────────
vi.mock("../hooks/useGoalMutations", () => ({
  useGoalMutations: () => ({
    addGoal: vi.fn(async () => ({ id: "g1", text: "Goal" })),
    deleteGoal: vi.fn(),
    setGoalLink: vi.fn(),
    clearAll: vi.fn(),
  }),
}));

vi.mock("../hooks/useReducedMotion", () => ({
  useReducedMotion: () => false,
}));

vi.mock("../hooks/useConfirm", () => ({
  useConfirm: () => mockConfirm,
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("../lib/feedback", () => ({
  feedback: {
    captureSaved: vi.fn(),
  },
}));

// Import component after all mocks are set up.
import { AddTaskSheet, type AddTaskSheetRef } from "../components/AddTaskSheet";
import { createTaskImageCoordinator } from "../lib/taskImageCoordinator";

// ─── tests ────────────────────────────────────────────────────────────────────

describe("AddTaskSheet", () => {
  let ref: { current: AddTaskSheetRef | null };
  const mockOnAdd = vi.fn(async () => true);
  const mockIsValidDeadline = vi.fn((raw: string) => {
    if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return { error: "Invalid date format" };
    }
    return { value: raw || undefined };
  });
  const mockOnSheetChange = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockConfirm.mockResolvedValue(true);
    ref = { current: null };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("opens and closes via ref methods", () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    expect(mockOnSheetChange).toHaveBeenCalledWith(true);
    expect(screen.getByTestId("modal")).toBeTruthy();

    act(() => {
      ref.current?.close();
    });

    expect(mockOnSheetChange).toHaveBeenCalledWith(false);
  });

  it("opens directly in the shared New goal mode", () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open("goal");
    });

    expect(screen.getByPlaceholderText("What do you want to achieve?")).toBeTruthy();
  });

  it("creates inbox task with title only", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    const titleInput = screen.getByTestId("title-input") as HTMLInputElement;

    fireEvent.change(titleInput, { target: { value: "New task" } });

    await act(async () => {
      fireEvent.keyDown(titleInput, { key: "Enter" });
    });

    await waitFor(() => {
      expect(mockOnAdd).toHaveBeenCalledTimes(1);
    });

    expect(mockOnAdd).toHaveBeenCalledWith({
      title: "New task",
      description: undefined,
      deadline: undefined,
      time: undefined,
      priority: undefined,
      goalId: undefined,
    });
  });

  it("keeps task Notes visible in the main capture flow", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => ref.current?.open());

    const notesInput = screen.getByPlaceholderText("Notes (optional)");
    expect(notesInput).toBeTruthy();
    fireEvent.change(notesInput, { target: { value: "Keep this context" } });
    fireEvent.change(screen.getByTestId("title-input"), { target: { value: "Capture notes" } });

    await act(async () => {
      fireEvent.click(screen.getByText("Save & close"));
    });

    await waitFor(() => {
      expect(mockOnAdd).toHaveBeenCalledWith(expect.objectContaining({
        title: "Capture notes",
        description: "Keep this context",
      }));
    });
  });

  it("claims one normalized image with the task, then resets while upload continues", async () => {
    let releaseGrant!: () => void;
    const grantPending = new Promise<void>((resolve) => {
      releaseGrant = resolve;
    });
    const issueGrant = vi.fn(async () => {
      await grantPending;
      return {
        uploadUrl: "https://provider.invalid/upload",
        signature: "signature",
        apiKey: "key",
        signedParameters: {},
      };
    });
    const coordinator = createTaskImageCoordinator({
      createUploadId: () => "upload_one",
      acquireSource: vi.fn(async (kind) => ({ kind, uri: "file:///source.jpg", previewUri: "file:///source.jpg" })),
      normalize: vi.fn(async () => ({
        uri: "file:///normalized.jpg",
        previewUri: "file:///normalized.jpg",
        encodingClass: "jpeg" as const,
        width: 800,
        height: 600,
        bytes: 100_000,
      })),
      stage: vi.fn(async () => undefined),
      issueGrant,
      upload: vi.fn(async () => ({
        publicId: "opaque",
        version: 1,
        signature: "verified",
        resourceType: "image",
        deliveryType: "authenticated",
        format: "jpg",
        width: 800,
        height: 600,
        bytes: 100_000,
        eager: [],
      })),
      verify: vi.fn(async () => ({ state: "verifying" as const })),
    });

    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
        taskImageCoordinator={coordinator}
      />
    );
    act(() => ref.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "Add Task image" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Task image from Photos" }));
    expect(await screen.findByAltText("Selected Task image preview")).toBeTruthy();

    const titleInput = screen.getByTestId("title-input") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Image task" } });
    await act(async () => fireEvent.keyDown(titleInput, { key: "Enter" }));

    expect(mockOnAdd).toHaveBeenCalledWith(expect.objectContaining({
      title: "Image task",
      imageUploadId: "upload_one",
    }));
    expect(screen.getByRole("button", { name: "Add Task image" })).toBeTruthy();
    await waitFor(() => expect(issueGrant).toHaveBeenCalledTimes(1));
    releaseGrant();
  });

  it("saves the Capture deadline when the optional time is skipped", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    fireEvent.click(screen.getByRole("button", { name: "When, Inbox" }));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip time" }));
    fireEvent.change(screen.getByTestId("title-input"), { target: { value: "Today task" } });
    fireEvent.click(screen.getByText("Save & close"));

    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`;
    await waitFor(() => {
      expect(mockOnAdd).toHaveBeenCalledWith({
        title: "Today task",
        description: undefined,
        deadline: today,
        time: undefined,
        priority: undefined,
        goalId: undefined,
      });
    });
  });

  it("treats Today as an unsaved planning choice", () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => ref.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "When, Inbox" }));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));

    expect(ref.current?.hasDraftChanges()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Skip time" }));
    expect(screen.getByText("Discard")).toBeTruthy();
  });

  it("edits an exact time inline in the Capture schedule before saving", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => ref.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "When, Inbox" }));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    fireEvent.change(screen.getByLabelText("Hour"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Minute"), { target: { value: "37" } });
    fireEvent.click(screen.getByRole("button", { name: "PM" }));
    expect(screen.getByText("Today · 4:37 PM")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use 4:37 PM" }));
    expect(screen.getByRole("button", { name: "When, Today · 4:37 PM" })).toBeTruthy();
    expect(mockOnAdd).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Priority, No priority" }));
    fireEvent.click(screen.getByText("P2 · Medium"));
    expect(screen.getByRole("button", { name: "Priority, P2 · Medium" })).toBeTruthy();

    fireEvent.change(screen.getByTestId("title-input"), { target: { value: "Timed task" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save & close" })));
    expect(mockOnAdd).toHaveBeenCalledWith(expect.objectContaining({ time: "16:37" }));
  });

  it("searches Capture goals and stages a selection", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => ref.current?.open());
    fireEvent.click(screen.getByRole("button", { name: "Goal, No goal" }));
    const search = screen.getByRole("textbox", { name: "Search goals" });

    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("No Goals match “missing”.")).toBeTruthy();
    fireEvent.change(search, { target: { value: "Systemd" } });
    fireEvent.click(screen.getByText("Systemd Manager"));
    expect(screen.getByRole("button", { name: "Goal, Systemd Manager" })).toBeTruthy();

    fireEvent.change(screen.getByTestId("title-input"), { target: { value: "Linked task" } });
    await act(async () => fireEvent.click(screen.getByText("Save & close")));

    await waitFor(() => {
      expect(mockOnAdd).toHaveBeenCalledWith(expect.objectContaining({
        goalId: "goal-systemd",
      }));
    });
  });

  it("disables submit when title is empty", () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    const addBtn = screen.getByText("Save & close");
    expect(addBtn.parentElement).toHaveProperty("disabled", true);
  });

  it("shows discard alongside add when there are draft changes", () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    const titleInput = screen.getByTestId("title-input") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Draft" } });

    expect(screen.getByText("Save & close")).toBeTruthy();
    expect(screen.getByText("Discard")).toBeTruthy();
  });

  it("creates an optional first task when saving a goal from Capture", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open("goal");
    });

    fireEvent.change(screen.getByPlaceholderText("What do you want to achieve?"), {
      target: { value: "Launch parity redesign" },
    });
    fireEvent.change(screen.getByPlaceholderText("Add the first task"), {
      target: { value: "Fix Settings first" },
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Create goal"));
    });

    await waitFor(() => {
      expect(mockOnAdd).toHaveBeenCalledWith({
        title: "Fix Settings first",
        description: undefined,
        deadline: undefined,
        time: undefined,
        priority: undefined,
        goalId: "g1",
      });
    });
  });

  it("keeps the goal draft open when the optional first task fails", async () => {
    mockOnAdd.mockResolvedValueOnce(false);

    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open("goal");
    });

    fireEvent.change(screen.getByPlaceholderText("What do you want to achieve?"), {
      target: { value: "Launch parity redesign" },
    });
    fireEvent.change(screen.getByPlaceholderText("Add the first task"), {
      target: { value: "Fix Settings first" },
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Create goal"));
    });

    await waitFor(() => expect(mockOnAdd).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("modal")).toBeTruthy();
    expect(screen.getByPlaceholderText("What do you want to achieve?").getAttribute("value")).toBe(
      "Launch parity redesign"
    );
    expect(screen.getByPlaceholderText("Add the first task").getAttribute("value")).toBe(
      "Fix Settings first"
    );
  });

  it("defaults the When planner to Inbox each time the sheet opens", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 3, 10, 0, 0));

    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    expect(screen.getByRole("button", { name: "When, Inbox" })).toBeTruthy();

    act(() => {
      ref.current?.close();
    });

    vi.setSystemTime(new Date(2026, 6, 5, 10, 0, 0));

    act(() => {
      ref.current?.open();
    });

    expect(screen.getByRole("button", { name: "When, Inbox" })).toBeTruthy();
  });

  it("does not offer Exact time for an Inbox task", () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    expect(screen.queryByRole("button", { name: "Exact time, Not set" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show more capture options" })).toBeNull();
  });

  it("Enter saves and keeps the sheet open with the title cleared", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    const titleInput = screen.getByTestId("title-input") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "First thought" } });
    await act(async () => {
      fireEvent.keyDown(titleInput, { key: "Enter" });
    });

    await waitFor(() => expect(mockOnAdd).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("modal")).toBeTruthy();
    expect(mockOnSheetChange).not.toHaveBeenCalledWith(false);
    expect((screen.getByTestId("title-input") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("✓ Saved · 1 captured")).toBeTruthy();
  });

  it("keeps when-context sticky across a burst and counts saves", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    const titleInput = screen.getByTestId("title-input") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "First" } });
    await act(async () => {
      fireEvent.keyDown(titleInput, { key: "Enter" });
    });
    fireEvent.change(titleInput, { target: { value: "Second" } });
    await act(async () => {
      fireEvent.keyDown(titleInput, { key: "Enter" });
    });

    await waitFor(() => expect(mockOnAdd).toHaveBeenCalledTimes(2));
    expect(mockOnAdd).toHaveBeenNthCalledWith(2, {
      title: "Second",
      description: undefined,
      deadline: undefined,
      time: undefined,
      priority: undefined,
      goalId: undefined,
    });
    expect(screen.getByText("✓ Saved · 2 captured")).toBeTruthy();
  });

  it("footer Save & close saves the current title and dismisses", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    fireEvent.change(screen.getByTestId("title-input"), { target: { value: "Last one" } });
    await act(async () => {
      fireEvent.click(screen.getByText("Save & close"));
    });

    await waitFor(() => expect(mockOnAdd).toHaveBeenCalledTimes(1));
    expect(mockOnSheetChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("modal")).toBeNull();
  });

  it("asks to discard a dirty draft when the backdrop is tapped", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => ref.current?.open());
    fireEvent.change(screen.getByTestId("title-input"), { target: { value: "Keep this thought" } });

    await act(async () => fireEvent.click(screen.getByLabelText("Dismiss")));

    expect(mockOnSheetChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId("modal")).toBeNull();
  });

  it("keeps a dirty draft when backdrop discard is cancelled", async () => {
    mockConfirm.mockResolvedValueOnce(false);
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => ref.current?.open());
    fireEvent.change(screen.getByTestId("title-input"), { target: { value: "Keep this thought" } });
    await act(async () => fireEvent.click(screen.getByLabelText("Dismiss")));

    expect(screen.getByTestId("modal")).toBeTruthy();
    expect((screen.getByTestId("title-input") as HTMLInputElement).value).toBe("Keep this thought");
    expect(mockOnSheetChange).not.toHaveBeenCalledWith(false);
  });

  it("offers Done mid-burst when the title is empty and closes without saving", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open();
    });

    const titleInput = screen.getByTestId("title-input") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "Only thought" } });
    await act(async () => {
      fireEvent.keyDown(titleInput, { key: "Enter" });
    });
    await waitFor(() => expect(mockOnAdd).toHaveBeenCalledTimes(1));

    const doneBtn = screen.getByText("Done");
    await act(async () => {
      fireEvent.click(doneBtn);
    });

    expect(mockOnAdd).toHaveBeenCalledTimes(1);
    expect(mockOnSheetChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId("modal")).toBeNull();
  });

  it("saving a goal still closes the sheet (goals are not burst items)", async () => {
    render(
      <AddTaskSheet
        ref={ref}
        onAdd={mockOnAdd}
        isValidDeadline={mockIsValidDeadline}
        onSheetChange={mockOnSheetChange}
      />
    );

    act(() => {
      ref.current?.open("goal");
    });

    fireEvent.change(screen.getByPlaceholderText("What do you want to achieve?"), {
      target: { value: "Ship the redesign" },
    });
    await act(async () => {
      fireEvent.click(screen.getByText("Create goal"));
    });

    await waitFor(() => expect(mockOnSheetChange).toHaveBeenCalledWith(false));
    expect(screen.queryByTestId("modal")).toBeNull();
  });
});
