/** @vitest-environment happy-dom */
import { act, renderHook } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileTask } from "../components/TaskCard";
import { DEFAULT_PREFERENCES } from "../lib/userPreferences";

const planReminders = vi.fn(() => []);
const syncRemindersAsync = vi.fn(async (_specs: unknown) => undefined);
const queueReminderSync = vi.fn((getSpecs: () => unknown[], onError: (e: unknown) => void) => {
  void syncRemindersAsync(getSpecs()).catch(onError);
});

vi.mock("../lib/planReminders", () => ({ planReminders }));
vi.mock("../lib/syncReminders", () => ({ syncRemindersAsync, queueReminderSync }));
vi.mock("../lib/logger", () => ({ classifyError: () => "unknown", mobileLogger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

let useReminderSync: typeof import("../hooks/useReminderSync").useReminderSync;

describe("useReminderSync", () => {
  const tasks: MobileTask[] = [
    { _id: "task-1" as MobileTask["_id"], title: "Ping", deadline: "2026-06-20", time: "10:00", scheduledAt: 0, position: 0, updatedAt: 0, createdAt: 0 },
  ];
  let appStateHandler: ((state: string) => void) | undefined;
  let removeSubscription = vi.fn();

  beforeAll(async () => { ({ useReminderSync } = await import("../hooks/useReminderSync")); });

  beforeEach(() => {
    vi.clearAllMocks();
    removeSubscription = vi.fn();
    appStateHandler = undefined;
    queueReminderSync.mockImplementation((getSpecs: () => unknown[], onError: (e: unknown) => void) => {
      void syncRemindersAsync(getSpecs()).catch(onError);
    });
    vi.spyOn(AppState, "addEventListener").mockImplementation((_ev, fn) => {
      appStateHandler = fn as (state: string) => void;
      return { remove: removeSubscription };
    });
  });

  afterEach(() => { vi.restoreAllMocks(); appStateHandler = undefined; });

  it("syncs on mount and re-syncs across foreground, task, and preference changes before cleanup", () => {
    const { rerender, unmount } = renderHook(
      ({ currentTasks, currentPrefs, enabled }) => useReminderSync(currentTasks, currentPrefs, enabled),
      { initialProps: { currentTasks: tasks, currentPrefs: DEFAULT_PREFERENCES, enabled: true } },
    );
    expect(syncRemindersAsync).toHaveBeenCalledTimes(1);

    act(() => { appStateHandler?.("background"); appStateHandler?.("active"); });
    rerender({ currentTasks: [{ ...tasks[0], deadline: "2026-06-23" }], currentPrefs: DEFAULT_PREFERENCES, enabled: true });
    rerender({ currentTasks: tasks, currentPrefs: { ...DEFAULT_PREFERENCES, morningDigestTime: "08:30" }, enabled: true });

    expect(planReminders).toHaveBeenCalledTimes(4);
    expect(syncRemindersAsync).toHaveBeenCalledTimes(4);

    removeSubscription.mockClear();
    unmount();
    expect(removeSubscription).toHaveBeenCalledTimes(1);
  });

  it("skips scheduling and subscriptions when reminders are disabled", () => {
    const spy = vi.spyOn(AppState, "addEventListener");
    renderHook(() => useReminderSync(tasks, DEFAULT_PREFERENCES, false));
    expect(planReminders).not.toHaveBeenCalled();
    expect(syncRemindersAsync).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });
});
