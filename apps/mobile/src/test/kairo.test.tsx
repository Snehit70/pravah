/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { BackHandler } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KairoTaskInput } from "../lib/kairoApi";

vi.mock("../components/ScrollViewWithScrollbar", async () => {
  const { ScrollView } = await import("react-native");
  return { ScrollViewWithScrollbar: ScrollView };
});
vi.mock("../components/FlatListWithScrollbar", async () => {
  const { FlatList } = await import("react-native");
  return { FlatListWithScrollbar: FlatList };
});

const mockAddTask = vi.fn(async () => undefined);
const mockConvexQuery = vi.fn(async () => ({ totalOverdue: 0, groups: [], orphans: [], planToken: "preview-token" }));
vi.mock("convex/react", () => ({
  useMutation: () => mockAddTask,
  useConvex: () => ({ query: mockConvexQuery }),
}));

const mockGetKairoConfig = vi.fn();
const mockIsKairoConfigured = vi.fn();
vi.mock("../lib/kairoConfig", () => ({
  getKairoConfig: () => mockGetKairoConfig(),
  isKairoConfigured: (cfg: unknown) => mockIsKairoConfigured(cfg),
  getKairoProviderLabel: (p: string) => (p === "anthropic" ? "Anthropic" : p === "gemini" ? "Gemini" : "OpenAI"),
}));
vi.mock("../hooks/useGoals", () => ({ useGoals: () => ({ goals: [], isHydrated: true }), useGoalLinks: () => ({}) }));
const mockConfirm = vi.fn(async () => true);
vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => mockConfirm }));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Kairo } from "../components/Kairo";

const sampleTasks: KairoTaskInput[] = [
  { _id: "task1", title: "Task 1" },
  { _id: "task2", title: "Task 2", deadline: "2026-05-05" },
];

const useConfigured = () => {
  mockGetKairoConfig.mockResolvedValue({
    apiKey: "sk-test",
    baseUrl: "https://api.anthropic.com/v1/messages",
    model: "claude-3-5-sonnet-20241022",
    providerFormat: "anthropic",
  });
  mockIsKairoConfigured.mockReturnValue(true);
};

describe("Kairo", () => {
  let backHandlers: Array<() => boolean> = [];

  beforeEach(async () => {
    vi.clearAllMocks();
    await AsyncStorage.clear();
    backHandlers = [];
    vi.spyOn(BackHandler, "addEventListener").mockImplementation((_e, fn) => {
      backHandlers.push(fn as () => boolean);
      return { remove: () => { backHandlers = backHandlers.filter((h) => h !== fn); } };
    });
    global.fetch = vi.fn();
  });

  afterEach(() => { vi.restoreAllMocks(); });

  const renderKairo = (props: Partial<React.ComponentProps<typeof Kairo>> = {}) => {
    const base: React.ComponentProps<typeof Kairo> = {
      tasks: sampleTasks,
      inboxTasks: [sampleTasks[0]],
      isAllTasksReady: true,
      visible: false,
      onClose: vi.fn(),
      ...props,
    };
    const view = render(<Kairo {...base} />);
    return { ...view, setVisible: (visible: boolean, next = {}) => view.rerender(<Kairo {...base} {...next} visible={visible} />) };
  };

  const compose = async (text: string) => {
    fireEvent.change(await screen.findByPlaceholderText("Ask Kairo anything…"), { target: { value: text } });
    const send = screen.getByRole("button", { name: /send message/i });
    await waitFor(() => expect(send.getAttribute("aria-disabled")).toBeNull());
    return send;
  };

  it("renders closed until opened, closes via back button, and unwinds history on hardware back", async () => {
    useConfigured();
    const onClose = vi.fn();
    const view = renderKairo({ onClose });
    expect(screen.queryByPlaceholderText("Ask Kairo anything…")).toBeNull();

    act(() => view.setVisible(true));
    await screen.findByPlaceholderText("Ask Kairo anything…");

    fireEvent.click(screen.getByRole("button", { name: /show chat list/i }));
    expect(screen.getByText("Chats")).toBeTruthy();

    act(() => { backHandlers[backHandlers.length - 1]?.(); });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText("Chats")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /close kairo/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("prompts for configuration without network calls when unconfigured", async () => {
    mockGetKairoConfig.mockResolvedValue({ apiKey: "", baseUrl: "", model: "", providerFormat: "anthropic" });
    mockIsKairoConfigured.mockReturnValue(false);
    renderKairo({ visible: true });

    const send = await compose("Help me");
    await act(async () => { fireEvent.click(send); });
    await waitFor(() => expect(screen.getByText(/I need a provider, API key/i)).toBeTruthy());
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("defers message while workspace loads and replays once ready", async () => {
    useConfigured();
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ type: "text", text: "Here's your plan" }] }),
    });
    const view = renderKairo({ tasks: [], inboxTasks: [], isAllTasksReady: false, visible: true });

    const send = await compose("Plan my week");
    await act(async () => { fireEvent.click(send); });
    expect(screen.getByText(/Loading your workspace/i)).toBeTruthy();
    expect(global.fetch).not.toHaveBeenCalled();

    view.setVisible(true, { tasks: sampleTasks, inboxTasks: [sampleTasks[0]], isAllTasksReady: true });
    await waitFor(() => expect(screen.getByText("Here's your plan")).toBeTruthy());
    expect(screen.queryByText(/Loading your workspace/i)).toBeNull();
  });

  it("sends chat prompts and applies confirmed tool mutations (skipping declined ones)", async () => {
    useConfigured();
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            { type: "tool_use", id: "t1", name: "add_task", input: { title: "Review PR", deadline: "2026-05-05" } },
            { type: "tool_use", id: "t2", name: "add_task", input: { title: "Write tests" } },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ content: [{ type: "text", text: "Added Review PR only." }] }),
      });
    mockConfirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    renderKairo({ visible: true });
    const send = await compose("Add tasks");
    await act(async () => { fireEvent.click(send); });

    await waitFor(() => expect(screen.getByText("Added Review PR only.")).toBeTruthy());
    expect(mockConfirm).toHaveBeenCalledTimes(2);
    expect(mockAddTask).toHaveBeenCalledTimes(1);
    expect(mockAddTask).toHaveBeenCalledWith({ title: "Review PR", deadline: "2026-05-05", source: "ai-agent" });
  });

  it.each([
    ["API", () => ({ ok: false, status: 401, json: async () => ({ error: { message: "Invalid API key" } }) }), /⚠ Invalid API key/i],
    ["network", () => Promise.reject(new Error("Network error")), /⚠ Network error/i],
  ] as const)("surfaces %s failures cleanly", async (_kind, mockImpl, pattern) => {
    useConfigured();
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(mockImpl);
    renderKairo({ visible: true });

    const send = await compose("Help");
    await act(async () => { fireEvent.click(send); });
    await waitFor(() => expect(screen.getByText(pattern)).toBeTruthy());
  });
});
