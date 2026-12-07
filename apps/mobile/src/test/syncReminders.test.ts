/** @vitest-environment happy-dom */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { getAllScheduledNotificationsAsync, cancelScheduledNotificationAsync, scheduleNotificationAsync } = vi.hoisted(() => ({
  getAllScheduledNotificationsAsync: vi.fn(),
  cancelScheduledNotificationAsync: vi.fn<(id: string) => Promise<void>>(async () => undefined),
  scheduleNotificationAsync: vi.fn(async () => "scheduled"),
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  getAllScheduledNotificationsAsync,
  cancelScheduledNotificationAsync,
  scheduleNotificationAsync,
  SchedulableTriggerInputTypes: { DATE: "date" },
}));

import { REMINDER_ID_PREFIX, type ReminderSpec } from "../lib/planReminders";

let mod: typeof import("../lib/syncReminders");

describe("syncReminders", () => {
  beforeAll(async () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    mod = await import("../lib/syncReminders");
  });

  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.useRealTimers(); });

  it("cancels stale/changed Pravah reminders, preserves foreign IDs, and schedules missing/updated specs", async () => {
    const fireAt = new Date(2026, 5, 18, 15, 0, 0, 0);
    getAllScheduledNotificationsAsync.mockResolvedValue([
      { identifier: `${REMINDER_ID_PREFIX}keep`, content: { title: "Pravah", body: "Keep" } },
      { identifier: `${REMINDER_ID_PREFIX}stale`, content: { title: "Pravah", body: "Stale" } },
      { identifier: `${REMINDER_ID_PREFIX}changed`, content: { title: "Pravah", body: "Old" } },
      { identifier: "foreign-id", content: {} },
    ]);

    await mod.syncRemindersAsync([
      { id: `${REMINDER_ID_PREFIX}keep`, fireAt, title: "Pravah", body: "Keep" },
      { id: `${REMINDER_ID_PREFIX}changed`, fireAt, title: "Pravah", body: "Updated" },
      { id: `${REMINDER_ID_PREFIX}new`, fireAt, title: "Pravah", body: "New" },
    ]);

    expect(cancelScheduledNotificationAsync.mock.calls.map(([id]) => id).sort()).toEqual([
      `${REMINDER_ID_PREFIX}changed`, `${REMINDER_ID_PREFIX}stale`,
    ]);
    expect(scheduleNotificationAsync).toHaveBeenCalledTimes(2);
    expect(scheduleNotificationAsync).toHaveBeenCalledWith({
      identifier: `${REMINDER_ID_PREFIX}new`,
      content: { title: "Pravah", body: "New", sound: true },
      trigger: { type: "date", date: fireAt, channelId: mod.REMINDERS_CHANNEL_ID },
    });
  });

  it("cancels only Pravah-managed reminders on reset", async () => {
    getAllScheduledNotificationsAsync.mockResolvedValue([
      { identifier: `${REMINDER_ID_PREFIX}one` },
      { identifier: "some-other-app" },
      { identifier: `${REMINDER_ID_PREFIX}two` },
    ]);
    await mod.cancelAllRemindersAsync();
    expect(cancelScheduledNotificationAsync.mock.calls.map(([id]) => id)).toEqual([
      `${REMINDER_ID_PREFIX}one`, `${REMINDER_ID_PREFIX}two`,
    ]);
  });

  it("debounces rapid sync calls with latest specs and reports failures via onError", async () => {
    vi.useFakeTimers();
    mod.__resetReminderSyncQueue();
    getAllScheduledNotificationsAsync.mockResolvedValue([]);

    const first = vi.fn(() => [] as ReminderSpec[]);
    const latest = vi.fn(() => [] as ReminderSpec[]);
    const onError = vi.fn();

    mod.queueReminderSync(first, onError);
    vi.advanceTimersByTime(399);
    expect(first).not.toHaveBeenCalled();
    mod.queueReminderSync(latest, onError);
    await vi.runAllTimersAsync();
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);

    getAllScheduledNotificationsAsync.mockRejectedValueOnce(new Error("boom"));
    mod.queueReminderSync(() => [], onError, 0);
    await vi.runAllTimersAsync();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
