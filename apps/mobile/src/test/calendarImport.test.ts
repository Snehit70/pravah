import { describe, expect, it } from "vitest";
import {
  addButtonLabel,
  badgeLabel,
  buildConfirmArgs,
  mergeConfirmResults,
  splitConfirmArgs,
  calendarCount,
  dayLabel,
  describeImportResult,
  emptyMessage,
  importWindow,
  initialSelection,
  multipleAccounts,
  rowWhen,
  selectedCount,
  setDeclinedSelected,
  toggleKey,
  type PreviewLike,
  type PreviewRowLike,
} from "../lib/calendarImport";

function row(key: string, overrides: Partial<PreviewRowLike> = {}): PreviewRowLike {
  return {
    key,
    members: [{ googleAccountId: "acct-a", externalKey: key }],
    groupKey: `group-${key}`,
    title: `Event ${key}`,
    deadline: "2030-01-10",
    time: "15:00",
    allDay: false,
    accountEmail: "a@example.com",
    alsoIn: [],
    badges: [],
    selected: true,
    externalUpdatedAt: "2030-01-01T00:00:00Z",
    ...overrides,
  };
}

function preview(overrides: Partial<PreviewLike> = {}): PreviewLike {
  return {
    windowStart: "2030-01-10",
    windowEnd: "2030-01-17",
    days: [
      { date: "2030-01-10", rows: [row("a"), row("b", { badges: ["declined"], selected: false })] },
      { date: "2030-01-11", rows: [row("c", { deadline: "2030-01-11" })] },
    ],
    alreadyImported: 2,
    changedSinceImport: [],
    skippedBefore: [row("s", { selected: false, skippedReason: "dismissed" })],
    ...overrides,
  };
}

describe("importWindow", () => {
  it("runs from local midnight today to local midnight one or seven days later", () => {
    const now = new Date(2030, 0, 10, 18, 45);
    const today = importWindow("today", now, "Asia/Kolkata");
    expect(today.today).toBe("2030-01-10");
    expect(today.timeMin).toMatch(/^2030-01-10T00:00:00[+-]\d\d:\d\d$/);
    expect(today.timeMax).toMatch(/^2030-01-11T00:00:00[+-]\d\d:\d\d$/);
    expect(today.timeZone).toBe("Asia/Kolkata");

    const week = importWindow("week", now, "Asia/Kolkata");
    expect(week.timeMax).toMatch(/^2030-01-17T00:00:00[+-]\d\d:\d\d$/);
    expect(Date.parse(week.timeMax) - Date.parse(week.timeMin)).toBeGreaterThanOrEqual(7 * 24 * 3600_000 - 3600_000);
  });

  it("rolls over month ends", () => {
    const window = importWindow("week", new Date(2030, 0, 29, 9), "UTC");
    expect(window.timeMax.startsWith("2030-02-05T00:00:00")).toBe(true);
  });
});

describe("labels", () => {
  it("names days relative to today", () => {
    expect(dayLabel("2030-01-10", "2030-01-10")).toBe("Today");
    expect(dayLabel("2030-01-11", "2030-01-10")).toBe("Tomorrow");
    expect(dayLabel("2030-01-14", "2030-01-10")).toBe("Mon, Jan 14");
  });

  it("describes when an event happens", () => {
    expect(rowWhen({ time: "09:30", deadline: "2030-01-10" })).toBe("09:30");
    expect(rowWhen({ deadline: "2030-01-10" })).toBe("All day");
    expect(rowWhen({ deadline: "2030-01-10", endsOn: "2030-01-12" })).toBe("All day · Jan 10 – Jan 12");
    expect(rowWhen({ deadline: "2030-01-10", startedOn: "2030-01-08", endsOn: "2030-01-12" })).toBe(
      "All day · Jan 8 – Jan 12"
    );
    expect(rowWhen({ deadline: "2030-01-10", startedOn: "2030-01-08" })).toBe("All day · Started Jan 8");
  });

  it("labels badges", () => {
    expect(badgeLabel("declined", {})).toBe("Declined");
    expect(badgeLabel("repeats", {})).toBe("Repeats");
    expect(badgeLabel("ended", {})).toBe("Ended");
    expect(badgeLabel("started_earlier", { startedOn: "2030-01-08" })).toBe("Started Jan 8");
  });

  it("phrases the empty state for one day or a range", () => {
    expect(emptyMessage("2030-01-10", "2030-01-11")).toBe("Nothing new today.");
    expect(emptyMessage("2030-01-10", "2030-01-17")).toBe("Nothing new between Jan 10 and Jan 16.");
  });

  it("labels the add button and the result", () => {
    expect(addButtonLabel(0)).toBe("Select events to add");
    expect(addButtonLabel(1)).toBe("Add 1 task");
    expect(addButtonLabel(4)).toBe("Add 4 tasks");
    expect(describeImportResult({ timelineCount: 1, inboxCount: 0, skippedCount: 0 })).toBe("Added 1 task to Timeline.");
    expect(describeImportResult({ timelineCount: 3, inboxCount: 1, skippedCount: 2 })).toBe(
      "Added 4: 3 on Timeline, 1 in Inbox. 2 were already imported."
    );
    expect(describeImportResult({ timelineCount: 0, inboxCount: 0, skippedCount: 1 })).toBe(
      "Nothing new was added. 1 was already imported."
    );
  });
});

describe("selection", () => {
  it("starts from the server's defaults and toggles keys", () => {
    const data = preview();
    const selected = initialSelection(data);
    expect([...selected].sort()).toEqual(["a", "c"]);
    expect(selectedCount(data, selected)).toBe(2);
    const withSkipped = toggleKey(selected, "s");
    expect(selectedCount(data, withSkipped)).toBe(3);
    expect(toggleKey(withSkipped, "a").has("a")).toBe(false);
  });

  it("selects or clears all declined rows", () => {
    const data = preview();
    const included = setDeclinedSelected(data, initialSelection(data), true);
    expect(included.has("b")).toBe(true);
    expect(setDeclinedSelected(data, included, false).has("b")).toBe(false);
  });

  it("detects more than one account", () => {
    expect(multipleAccounts(preview())).toBe(false);
    expect(multipleAccounts(preview({ skippedBefore: [row("s", { accountEmail: "b@example.com" })] }))).toBe(true);
  });
});

describe("buildConfirmArgs", () => {
  it("imports selected rows and records unselected new rows as skipped", () => {
    const data = preview();
    const selected = toggleKey(initialSelection(data), "s");
    const args = buildConfirmArgs(data, selected, "key-1");
    expect(args.idempotencyKey).toBe("key-1");
    expect(args.items.map((item) => item.members[0].externalKey)).toEqual(["a", "c", "s"]);
    expect(args.items[0]).toEqual({
      members: [{ googleAccountId: "acct-a", externalKey: "a" }],
      groupKey: "group-a",
      title: "Event a",
      description: undefined,
      deadline: "2030-01-10",
      time: "15:00",
      externalUpdatedAt: "2030-01-01T00:00:00Z",
    });
    // The declined row was left unchecked; the skipped row stays skipped.
    expect(args.dismissed).toEqual([
      {
        googleAccountId: "acct-a",
        externalKey: "b",
        groupKey: "group-b",
        externalUpdatedAt: "2030-01-01T00:00:00Z",
      },
    ]);
  });

  it("dismisses every member of a collapsed row", () => {
    const shared = row("m", {
      members: [
        { googleAccountId: "acct-a", externalKey: "m-a" },
        { googleAccountId: "acct-b", externalKey: "m-b" },
      ],
    });
    const data = preview({ days: [{ date: "2030-01-10", rows: [shared] }], skippedBefore: [] });
    const args = buildConfirmArgs(data, new Set(), "key-2");
    expect(args.items).toEqual([]);
    expect(args.dismissed.map((entry) => entry.externalKey)).toEqual(["m-a", "m-b"]);
  });
});

describe("splitConfirmArgs", () => {
  const item = (index: number) => ({
    members: [{ googleAccountId: "acct-a", externalKey: `k${index}` }],
    title: `Event ${index}`,
    deadline: "2030-01-10",
  });
  const skip = (index: number) => ({ googleAccountId: "acct-a", externalKey: `d${index}` });

  it("keeps a small confirm as one request with its own key", () => {
    const args = { idempotencyKey: "key", items: [item(0)], dismissed: [skip(0)] };
    expect(splitConfirmArgs(args)).toEqual([args]);
  });

  it("splits large confirms into batches the server accepts", () => {
    const args = {
      idempotencyKey: "key",
      items: Array.from({ length: 450 }, (_, index) => item(index)),
      dismissed: Array.from({ length: 10 }, (_, index) => skip(index)),
    };
    const batches = splitConfirmArgs(args);
    expect(batches.map((batch) => batch.idempotencyKey)).toEqual(["key:0", "key:1", "key:2"]);
    expect(batches.map((batch) => batch.items.length)).toEqual([200, 200, 50]);
    expect(batches.map((batch) => batch.dismissed.length)).toEqual([10, 0, 0]);
    expect(batches.flatMap((batch) => batch.items)).toEqual(args.items);
  });

  it("adds up the results of every batch", () => {
    expect(
      mergeConfirmResults([
        { taskIds: ["t1", "t2"], timelineCount: 2, inboxCount: 0, skippedCount: 1 },
        { taskIds: ["t3"], timelineCount: 1, inboxCount: 0, skippedCount: 0 },
      ])
    ).toEqual({ taskIds: ["t1", "t2", "t3"], timelineCount: 3, inboxCount: 0, skippedCount: 1 });
  });
});

describe("calendarCount", () => {
  it("counts chosen calendars on active accounts with Calendar access", () => {
    expect(
      calendarCount([
        { capabilities: ["calendar"], status: "active", calendarIds: ["primary", "team"] },
        { capabilities: ["gmail"], status: "active", calendarIds: [] },
        { capabilities: ["calendar"], status: "needs_reconnect", calendarIds: ["primary"] },
      ])
    ).toBe(2);
  });
});
