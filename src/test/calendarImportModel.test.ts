import { describe, expect, it } from "vitest";
import {
  MAX_EVENT_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  buildEventDescription,
  collapseCandidates,
  eventGroupKey,
  mapCalendarEvent,
  ownResponse,
  parseCalendarExternalKey,
  selectedByDefault,
  stripHtml,
  type CalendarCandidate,
  type GoogleCalendarEvent,
  type MapContext,
} from "../../convex/calendarImportModel";

const NOW = Date.parse("2030-01-10T12:00:00+05:30");

function context(overrides: Partial<MapContext> = {}): MapContext {
  return {
    googleAccountId: "acct-a",
    accountEmail: "A@Example.com",
    googleSub: "sub-a",
    calendarId: "primary",
    primaryCalendar: true,
    windowStart: "2030-01-10",
    now: NOW,
    ...overrides,
  };
}

function timed(id: string, start: string, end: string, extra: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent {
  return { id, summary: `Event ${id}`, start: { dateTime: start }, end: { dateTime: end }, ...extra };
}

function mapped(event: GoogleCalendarEvent, overrides: Partial<MapContext> = {}): CalendarCandidate {
  const candidate = mapCalendarEvent(event, context(overrides));
  if (!candidate) throw new Error("expected a candidate");
  return candidate;
}

describe("mapCalendarEvent", () => {
  it("maps a timed event to its local day and start time", () => {
    const candidate = mapped(timed("e1", "2030-01-10T15:30:00+05:30", "2030-01-10T16:00:00+05:30"));
    expect(candidate).toMatchObject({
      deadline: "2030-01-10",
      time: "15:30",
      allDay: false,
      badges: [],
      calendarId: "a@example.com",
      externalKey: "sub-a:a@example.com:e1",
      legacyKeys: ["e1", "a@example.com:e1"],
    });
    expect(candidate.endsOn).toBeUndefined();
    expect(candidate.startedOn).toBeUndefined();
  });

  it("keeps a secondary calendar id in the key", () => {
    const candidate = mapped(timed("e1", "2030-01-10T09:00:00+05:30", "2030-01-10T10:00:00+05:30"), {
      calendarId: "team@group.calendar.google.com",
      primaryCalendar: false,
    });
    expect(candidate.externalKey).toBe("sub-a:team@group.calendar.google.com:e1");
    expect(candidate.legacyKeys).toEqual(["e1", "team@group.calendar.google.com:e1"]);
  });

  it("treats all-day end dates as exclusive", () => {
    const single = mapped({ id: "d1", start: { date: "2030-01-11" }, end: { date: "2030-01-12" } });
    expect(single).toMatchObject({ deadline: "2030-01-11", allDay: true });
    expect(single.time).toBeUndefined();
    expect(single.endsOn).toBeUndefined();

    const multi = mapped({ id: "d2", start: { date: "2030-01-11" }, end: { date: "2030-01-14" } });
    expect(multi.endsOn).toBe("2030-01-13");
  });

  it("does not count a timed event ending at midnight as covering the next day", () => {
    const candidate = mapped(timed("e1", "2030-01-10T22:00:00+05:30", "2030-01-11T00:00:00+05:30"));
    expect(candidate.endsOn).toBeUndefined();
    const overnight = mapped(timed("e2", "2030-01-10T22:00:00+05:30", "2030-01-11T02:00:00+05:30"));
    expect(overnight.endsOn).toBe("2030-01-11");
  });

  it("carries an event that started before the window onto the first day without a time", () => {
    const candidate = mapped({ id: "trip", start: { date: "2030-01-08" }, end: { date: "2030-01-12" } });
    expect(candidate).toMatchObject({
      deadline: "2030-01-10",
      startedOn: "2030-01-08",
      endsOn: "2030-01-11",
      badges: ["started_earlier"],
    });
    expect(candidate.time).toBeUndefined();
    expect(selectedByDefault(candidate.badges)).toBe(false);
  });

  it("flags ended, declined and repeating events", () => {
    const ended = mapped(timed("e1", "2030-01-10T08:00:00+05:30", "2030-01-10T09:00:00+05:30"));
    expect(ended.badges).toEqual(["ended"]);

    const declined = mapped(
      timed("e2", "2030-01-10T15:00:00+05:30", "2030-01-10T16:00:00+05:30", {
        recurringEventId: "series",
        attendees: [{ self: true, responseStatus: "declined" }],
      })
    );
    expect(declined.response).toBe("declined");
    expect(declined.badges).toEqual(["declined", "repeats"]);
    expect(selectedByDefault(declined.badges)).toBe(false);
    expect(selectedByDefault(["repeats"])).toBe(true);
  });

  it("skips cancelled, working-location, birthday and malformed events", () => {
    const base = timed("e1", "2030-01-10T15:00:00+05:30", "2030-01-10T16:00:00+05:30");
    expect(mapCalendarEvent({ ...base, status: "cancelled" }, context())).toBeNull();
    expect(mapCalendarEvent({ ...base, eventType: "workingLocation" }, context())).toBeNull();
    expect(mapCalendarEvent({ ...base, eventType: "birthday" }, context())).toBeNull();
    expect(mapCalendarEvent({ ...base, id: undefined }, context())).toBeNull();
    expect(mapCalendarEvent({ id: "e2", start: {} }, context())).toBeNull();
    expect(mapCalendarEvent({ ...base, eventType: "focusTime" }, context())).not.toBeNull();
  });

  it("falls back to a placeholder title and caps long ones", () => {
    expect(mapped({ ...timed("e1", "2030-01-10T15:00:00+05:30", "2030-01-10T16:00:00+05:30"), summary: "  " }).title).toBe(
      "(Untitled event)"
    );
    const long = mapped({
      ...timed("e2", "2030-01-10T15:00:00+05:30", "2030-01-10T16:00:00+05:30"),
      summary: "x".repeat(MAX_TITLE_LENGTH + 50),
    });
    expect(long.title.length).toBe(MAX_TITLE_LENGTH);
    expect(long.title.endsWith("…")).toBe(true);
  });
});

describe("event descriptions", () => {
  it("puts location and links first, then the stripped body", () => {
    const description = buildEventDescription({
      location: " Room 4 ",
      hangoutLink: "https://meet.google.com/abc",
      htmlLink: "https://calendar.google.com/event?eid=1",
      description: "<p>Agenda</p><ul><li>One</li><li>Two &amp; three</li></ul>",
    });
    expect(description).toBe(
      [
        "Room 4",
        "https://meet.google.com/abc",
        "Open in Google Calendar: https://calendar.google.com/event?eid=1",
        "",
        "Agenda\n• One\n• Two & three",
      ].join("\n")
    );
  });

  it("caps the body and returns nothing for an empty event", () => {
    const description = buildEventDescription({ description: "y".repeat(MAX_EVENT_DESCRIPTION_LENGTH * 2) })!;
    expect(description.length).toBe(MAX_EVENT_DESCRIPTION_LENGTH);
    expect(buildEventDescription({})).toBeUndefined();
  });

  it("strips tags and decodes entities", () => {
    expect(stripHtml("a<br>b<br/>c &lt;d&gt; &quot;e&quot; &#39;f&#39;&nbsp;g")).toBe("a\nb\nc <d> \"e\" 'f' g");
  });
});

describe("own response", () => {
  it("reads the self attendee, and treats organizers and solo events as accepted", () => {
    expect(ownResponse({ attendees: [{ self: true, responseStatus: "tentative" }] })).toBe("tentative");
    expect(ownResponse({ attendees: [{ self: true, responseStatus: "needsAction" }] })).toBe("needsAction");
    expect(ownResponse({ organizer: { self: true }, attendees: [{ self: false }] })).toBe("accepted");
    expect(ownResponse({})).toBe("accepted");
  });
});

describe("external keys", () => {
  it("parses exactly three non-empty parts", () => {
    expect(parseCalendarExternalKey("sub:cal@x.com:evt")).toEqual({
      googleSub: "sub",
      calendarId: "cal@x.com",
      eventId: "evt",
    });
    expect(parseCalendarExternalKey("evt")).toBeNull();
    expect(parseCalendarExternalKey("cal:evt")).toBeNull();
    expect(parseCalendarExternalKey("sub::evt")).toBeNull();
    expect(parseCalendarExternalKey("a:b:c:d")).toBeNull();
  });
});

describe("grouping across accounts", () => {
  it("matches one instant written with different offsets", () => {
    const a = eventGroupKey({ iCalUID: "uid", start: { dateTime: "2030-01-10T15:00:00+05:30" } });
    const b = eventGroupKey({ iCalUID: "uid", start: { dateTime: "2030-01-10T09:30:00Z" } });
    expect(a).toBeDefined();
    expect(a).toBe(b);
    expect(eventGroupKey({ start: { dateTime: "2030-01-10T09:30:00Z" } })).toBeUndefined();
  });

  it("uses the original start of a moved recurring instance", () => {
    const moved = eventGroupKey({
      iCalUID: "uid",
      start: { dateTime: "2030-01-10T17:00:00Z" },
      originalStartTime: { dateTime: "2030-01-10T09:30:00Z" },
    });
    expect(moved).toBe(eventGroupKey({ iCalUID: "uid", start: { dateTime: "2030-01-10T09:30:00Z" } }));
  });

  it("collapses copies and picks the accepted one, then the primary calendar", () => {
    const meeting = (responseStatus: string) =>
      timed("m1", "2030-01-10T15:00:00+05:30", "2030-01-10T16:00:00+05:30", {
        iCalUID: "meeting-uid",
        attendees: [{ self: true, responseStatus }],
      });
    const declinedInA = mapped(meeting("declined"));
    const acceptedInB = mapped(meeting("accepted"), {
      googleAccountId: "acct-b",
      accountEmail: "b@example.com",
      googleSub: "sub-b",
    });
    const acceptedInShared = mapped(meeting("accepted"), {
      calendarId: "team@group.calendar.google.com",
      primaryCalendar: false,
    });
    const solo = mapped(timed("s1", "2030-01-10T18:00:00+05:30", "2030-01-10T19:00:00+05:30"));

    const groups = collapseCandidates([declinedInA, acceptedInShared, acceptedInB, solo, solo]);
    expect(groups).toHaveLength(2);
    const [group, alone] = groups;
    expect(group.representative.externalKey).toBe("sub-b:b@example.com:m1");
    expect(group.members.map((member) => member.externalKey)).toEqual([
      "sub-a:a@example.com:m1",
      "sub-a:team@group.calendar.google.com:m1",
      "sub-b:b@example.com:m1",
    ]);
    expect(group.alsoIn).toEqual(["A@Example.com"]);
    expect(alone.members).toHaveLength(1);
    expect(alone.alsoIn).toEqual([]);
  });
});
