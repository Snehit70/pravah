import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLocalDayBounds, msUntilNextLocalMidnight } from "../../packages/cli/src/localDay";
import { formatWaybarSegment } from "../../packages/cli/src/watchFormat";
import {
  buildSnapshot, describeSnapshotForHumans, isSnapshotStale, readSnapshot,
  resolveLockPath, resolveSnapshotDir, resolveSnapshotPath, SNAPSHOT_VERSION,
  writeSnapshotAtomically, type WatchSourceData,
} from "../../packages/cli/src/watchSnapshot";

const NOW = new Date(2026, 8, 28, 14, 30, 0);
const makeSnap = (overrides: Partial<WatchSourceData> = {}) =>
  buildSnapshot({
    convexUrl: "https://x.convex.cloud",
    boardTasks: [{ id: "t1", title: "Ship it", status: "timeline", deadline: "2026-09-28" }],
    completedToday: [], goals: [], goalLinks: {}, now: NOW, ...overrides,
  });

describe("pravah watch utilities", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "pravah-watch-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("resolves snapshot & lock paths and atomically writes owner-only valid JSON", () => {
    expect(resolveSnapshotDir({ XDG_RUNTIME_DIR: "/run/user/1000" })).toBe("/run/user/1000/pravah");
    expect(resolveSnapshotDir({ TMPDIR: "/tmp", UID: "1000" })).toBe("/tmp/pravah-1000");
    expect(resolveSnapshotPath({ XDG_RUNTIME_DIR: "/run/user/1000" })).toBe("/run/user/1000/pravah/snapshot.json");
    expect(resolveLockPath({ XDG_RUNTIME_DIR: "/run/user/1000" })).toBe("/run/user/1000/pravah/watch.pid");

    const path = join(dir, "nested", "snapshot.json");
    const first = makeSnap();
    writeSnapshotAtomically(path, first);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8").endsWith("\n")).toBe(true);
    expect(readSnapshot(path)).toEqual(first);
    expect(first.version).toBe(SNAPSHOT_VERSION);

    writeSnapshotAtomically(path, makeSnap({ boardTasks: [{ id: "t1", title: "X", status: "inbox" }, { id: "t2", title: "Y", status: "timeline" }] }));
    expect(readSnapshot(path)?.tasks.map((t) => t.id)).toEqual(["t1", "t2"]);

    writeFileSync(join(dir, "bad.json"), "{nope");
    writeFileSync(join(dir, "ver.json"), JSON.stringify({ version: 99 }));
    expect(readSnapshot(join(dir, "missing.json"))).toBeNull();
    expect(readSnapshot(join(dir, "bad.json"))).toBeNull();
    expect(readSnapshot(join(dir, "ver.json"))).toBeNull();
  });

  it("maps canonical Convex records into counts/goal-progress and survives malformed inputs", () => {
    const completedAt = new Date(2026, 8, 28, 9, 15, 0).getTime();
    const snap = makeSnap({
      boardTasks: [
        { _id: "jd7x", _creationTime: 1, title: "Scheduled thing", description: "details", deadline: "2026-09-28", time: "09:00", scheduledAt: 1, position: 0, source: "manual", estimatedMinutes: 30, tags: ["home"], priority: "p1", createdBy: "user", ownerTokenIdentifier: "o", createdAt: 1, updatedAt: 1 },
        { _id: "kq2z", _creationTime: 2, title: "Inbox thing", scheduledAt: 2, position: 1, source: "manual", tags: [], createdBy: "user", ownerTokenIdentifier: "o", createdAt: 2, updatedAt: 2 },
        { _id: "late", _creationTime: 4, title: "Late thing", deadline: "2026-09-01", scheduledAt: 4, position: 2, source: "manual", tags: [], createdBy: "user", ownerTokenIdentifier: "o", createdAt: 4, updatedAt: 4 },
      ],
      completedToday: [{ _id: "done1", _creationTime: 3, title: "Done thing", deadline: "2026-09-20", scheduledAt: 3, completedAt, position: 2, source: "manual", tags: ["work"], priority: "p2", createdBy: "user", ownerTokenIdentifier: "o", createdAt: 3, updatedAt: completedAt }],
      goals: [{ id: "g1", text: "Ship v2", description: "why", deadline: "2026-10-01", priority: "p1", createdAt: 1 }, { id: "g2", text: "Idle" }],
      goalLinks: { jd7x: "g1", done1: "g1" },
    });
    expect(snap.counts).toEqual({ active: 3, inbox: 1, timeline: 2, overdue: 1, completedToday: 1, goals: 2 });
    expect(snap.goals).toMatchObject([
      { id: "g1", linkedTasks: 1, completedTasks: 1 },
      { id: "g2", linkedTasks: 0, completedTasks: 0 },
    ]);
    expect(snap.tasks.find((t) => t.id === "done1")).toMatchObject({ status: "completed", completedAt, goalId: "g1" });

    const malformed = buildSnapshot({ convexUrl: "https://x.convex.cloud", boardTasks: null, completedToday: "nope", goals: [{ id: 5 }], goalLinks: null, now: NOW } as unknown as WatchSourceData);
    expect(malformed.counts.active).toBe(0);
    expect(malformed.goals).toEqual([]);
  });

  it("formats Waybar segments, flags stale/error states, escapes pango markup, and computes local day bounds", () => {
    const dueSnap = makeSnap({
      boardTasks: [
        { id: "t1", title: "Late", status: "timeline", deadline: "2026-09-01" },
        { id: "t2", title: "Fish & <Chips>", status: "timeline", deadline: "2026-09-28", time: "09:05", priority: "p1" },
      ],
      completedToday: [{ id: "t4", title: "Done", status: "completed" }],
      goals: [{ id: "g1", text: "Ship" }],
    });
    const seg = formatWaybarSegment(dueSnap);
    expect(seg.class).toBe("has-tasks");
    expect(seg.text).toContain("Fish &amp; &lt;Chips&gt;");
    expect(seg.text).toContain("9:05");
    expect(seg.text).not.toContain("Fish & <Chips>");
    expect(JSON.parse(JSON.stringify(seg))).toEqual(seg);

    expect(formatWaybarSegment({ ...dueSnap, errors: ["goals:list"] })).toMatchObject({ class: "error" });
    expect(formatWaybarSegment(makeSnap({ boardTasks: [] })).class).toBe("clear");
    expect(isSnapshotStale(dueSnap, NOW.getTime())).toBe(false);
    expect(isSnapshotStale(dueSnap, NOW.getTime() + 11 * 60 * 1000)).toBe(true);
    expect(describeSnapshotForHumans(dueSnap)).toMatch(/2026-09-28.*1 overdue.*1 done today.*1 goals/);

    const bounds = getLocalDayBounds(new Date(2026, 8, 28, 0, 0, 0, 1));
    expect(bounds.endMs - bounds.startMs).toBe(24 * 60 * 60 * 1000);
    expect(msUntilNextLocalMidnight(new Date(2026, 8, 28, 23, 59, 30))).toBeGreaterThan(0);
    expect(msUntilNextLocalMidnight(new Date(2026, 8, 28, 0, 0, 0, 0))).toBeGreaterThan(0);
  });
});
