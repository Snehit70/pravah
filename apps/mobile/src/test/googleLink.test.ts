import { describe, expect, it } from "vitest";
import {
  describeAccountActivity,
  isCalendarSelected,
  missingCapabilities,
  parseGoogleLinkReturn,
  toggleCalendar,
} from "../lib/googleLink";

describe("parseGoogleLinkReturn", () => {
  it("reads the status from the callback deep link on any scheme", () => {
    expect(parseGoogleLinkReturn("pravah://sync/linked?status=ok")).toEqual({ status: "ok" });
    expect(parseGoogleLinkReturn("pravah-e2e://sync/linked/?status=ok")).toEqual({ status: "ok" });
    expect(parseGoogleLinkReturn("pravah://sync/linked?status=error")).toEqual({ status: "error" });
  });

  it("treats a missing or unknown status as an error", () => {
    expect(parseGoogleLinkReturn("pravah://sync/linked")).toEqual({ status: "error" });
    expect(parseGoogleLinkReturn("pravah://sync/linked?status=weird")).toEqual({ status: "error" });
  });

  it("ignores other links", () => {
    expect(parseGoogleLinkReturn(null)).toBeNull();
    expect(parseGoogleLinkReturn("pravah://widget/add")).toBeNull();
    expect(parseGoogleLinkReturn("pravah://sync")).toBeNull();
    expect(parseGoogleLinkReturn("not a url")).toBeNull();
  });
});

describe("missingCapabilities", () => {
  it("lists what the account has not granted", () => {
    expect(missingCapabilities(["calendar"])).toEqual(["gmail"]);
    expect(missingCapabilities(["gmail", "calendar"])).toEqual([]);
  });
});

describe("describeAccountActivity", () => {
  const now = Date.UTC(2026, 10, 29, 12);
  it("falls back to the link time", () => {
    expect(describeAccountActivity({ createdAt: now - 30_000 }, now)).toBe("Linked just now");
  });

  it("joins calendar and mail activity", () => {
    expect(
      describeAccountActivity(
        {
          createdAt: now - 10 * 86_400_000,
          lastCalendarImportAt: now - 5 * 60_000,
          lastGmailScanAt: now - 26 * 3_600_000,
        },
        now
      )
    ).toBe("Calendar imported 5 min ago · Mail scanned yesterday");
  });
});

describe("calendar selection", () => {
  const primary = { id: "me@example.com", primary: true };
  const work = { id: "work@group.calendar.google.com", primary: false };

  it("treats the primary alias as the primary calendar", () => {
    expect(isCalendarSelected(["primary"], primary)).toBe(true);
    expect(isCalendarSelected(["primary"], work)).toBe(false);
  });

  it("deselecting the primary calendar drops the alias", () => {
    expect(toggleCalendar(["primary", work.id], primary)).toEqual([work.id]);
  });

  it("selecting stores real ids and keeps the alias for others", () => {
    expect(toggleCalendar(["primary"], work)).toEqual(["primary", work.id]);
    expect(toggleCalendar([], primary)).toEqual([primary.id]);
  });
});
