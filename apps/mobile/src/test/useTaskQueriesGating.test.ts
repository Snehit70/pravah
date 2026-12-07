/** @vitest-environment happy-dom */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const useQueryMock = vi.fn();
vi.mock("convex/react", () => ({ useQuery: (...args: unknown[]) => useQueryMock(...args) }));
vi.mock("../../../../convex/_generated/api", () => ({
  api: {
    tasks: {
      listTasks: { __ref: "tasks.listTasks" },
      listTodayCompletedTasks: { __ref: "tasks.listTodayCompletedTasks" },
      getTimeline: { __ref: "tasks.getTimeline" },
    },
    taskImages: { listWorkspaceImageCollections: { __ref: "taskImages.listWorkspaceImageCollections" } },
  },
}));

import { localDayBounds } from "../lib/timelineDone";
import { TIMELINE_FAR_FUTURE, buildTimelineWindow, nextIsoDate, useTaskQueries } from "../hooks/useTaskQueries";

const LIST_REF = { __ref: "tasks.listTasks" };
const TIMELINE_REF = { __ref: "tasks.getTimeline" };
const COMPLETED_TODAY_REF = { __ref: "tasks.listTodayCompletedTasks" };
const IMAGE_COLLECTIONS_REF = { __ref: "taskImages.listWorkspaceImageCollections" };
const callsTo = (ref: { __ref: string }, args?: unknown) =>
  useQueryMock.mock.calls.filter(([fn, p]) => (fn as { __ref?: string }).__ref === ref.__ref && (args === undefined || JSON.stringify(p) === JSON.stringify(args)));

describe("useTaskQueries", () => {
  beforeEach(() => { useQueryMock.mockReset(); useQueryMock.mockReturnValue([]); });
  afterEach(() => { useQueryMock.mockReset(); });

  it("skips queries while signed out and gates optional subscriptions until enabled", () => {
    const { result: signedOut } = renderHook(() => useTaskQueries({ isAuthenticated: false }));
    expect(signedOut.current.isAllTasksReady).toBe(false);
    expect(callsTo(LIST_REF).every(([, p]) => p === "skip")).toBe(true);

    useQueryMock.mockReset();
    useQueryMock.mockReturnValue([]);
    const window = buildTimelineWindow(new Date());
    const { startMs, endMs } = localDayBounds(window.today);
    const { result: minimal } = renderHook(() => useTaskQueries({ isAuthenticated: true }));
    expect(callsTo(LIST_REF, {})).toHaveLength(0);
    expect(callsTo(LIST_REF, { status: "completed" })).toHaveLength(0);
    expect(callsTo(IMAGE_COLLECTIONS_REF, "skip")).toHaveLength(1);
    expect(callsTo(TIMELINE_REF, { endDate: window.queryEndDate })).toHaveLength(1);
    expect(minimal.current.isAllTasksReady).toBe(true);

    useQueryMock.mockReset();
    useQueryMock.mockReturnValue([]);
    renderHook(() => useTaskQueries({ isAuthenticated: true, includeCompletedHistory: true }));
    expect(callsTo(LIST_REF, { status: "completed" })).toHaveLength(1);

    useQueryMock.mockReset();
    useQueryMock.mockReturnValue([]);
    renderHook(() => useTaskQueries({ isAuthenticated: true, includeCompletedToday: true }));
    expect(callsTo(COMPLETED_TODAY_REF, { dayStartMs: startMs, dayEndMs: endMs })).toHaveLength(1);
  });

  it.each([LIST_REF.__ref, TIMELINE_REF.__ref])("reports task readiness false while %s is undefined", (pending) => {
    useQueryMock.mockImplementation((ref: { __ref?: string }, args: unknown) =>
      ref.__ref === pending && args !== "skip" ? undefined : []);
    expect(renderHook(() => useTaskQueries({ isAuthenticated: true })).result.current.isAllTasksReady).toBe(false);
  });

  it("keeps image readiness false until workspace collections resolve", () => {
    useQueryMock.mockImplementation((ref: { __ref?: string }) => (ref.__ref === IMAGE_COLLECTIONS_REF.__ref ? undefined : []));
    expect(renderHook(() => useTaskQueries({ isAuthenticated: true, includeImages: true })).result.current.isImageCollectionsReady).toBe(false);
  });

  it("adds disjoint later timeline subscription on demand without changing near args", () => {
    const NEAR_END = "2026-11-21";
    const later = { startDate: "2026-11-22", endDate: TIMELINE_FAR_FUTURE };
    let laterResult: unknown = undefined;
    useQueryMock.mockImplementation((ref: { __ref?: string }, args: unknown) => {
      if (ref.__ref !== TIMELINE_REF.__ref) return [];
      if (JSON.stringify(args) === JSON.stringify(later)) return laterResult;
      return args === "skip" ? undefined : { "2026-11-08": [{ _id: "near", title: "near", deadline: "2026-11-08", position: 0 }] };
    });

    const { result, rerender } = renderHook(
      ({ includeLaterTimeline }) => useTaskQueries({ isAuthenticated: true, nearTimelineEnd: NEAR_END, includeLaterTimeline }),
      { initialProps: { includeLaterTimeline: false } },
    );
    expect(result.current.isLaterTimelineLoading).toBe(false);

    rerender({ includeLaterTimeline: true });
    expect(result.current.isLaterTimelineLoading).toBe(true);
    expect(result.current.scheduledTasks.map((t) => t._id)).toEqual(["near"]);

    laterResult = { "2026-12-01": [{ _id: "later", title: "later", deadline: "2026-12-01", position: 0 }] };
    rerender({ includeLaterTimeline: true });
    expect(result.current.hasLaterTimeline).toBe(true);
    expect(result.current.scheduledTasks.map((t) => t._id)).toEqual(["near", "later"]);
    expect(nextIsoDate("2026-11-30")).toBe("2026-12-01");
    expect(nextIsoDate("2026-12-31")).toBe("2027-01-01");
    expect(nextIsoDate("2028-02-28")).toBe("2028-02-29");
  });
});
