// Pure Google Calendar → import candidate mapping. No Convex or network
// access, so the rules are unit-testable on their own.

export const MAX_TITLE_LENGTH = 200;
export const MAX_EVENT_DESCRIPTION_LENGTH = 1500;
export const MAX_TASK_DESCRIPTION_LENGTH = 2400;
export const MAX_WINDOW_DAYS = 8;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isClockTime(value: string): boolean {
  return TIME_RE.test(value);
}

export function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/** The subset of a Google Calendar `Event` resource the import reads. */
export type GoogleCalendarEvent = {
  id?: string;
  status?: string;
  eventType?: string;
  summary?: string;
  description?: string;
  location?: string;
  hangoutLink?: string;
  htmlLink?: string;
  iCalUID?: string;
  recurringEventId?: string;
  updated?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  originalStartTime?: { date?: string; dateTime?: string };
  organizer?: { self?: boolean };
  attendees?: Array<{ self?: boolean; responseStatus?: string }>;
};

export type ResponseStatus = "accepted" | "tentative" | "needsAction" | "declined";

export type CandidateBadge = "declined" | "repeats" | "ended" | "started_earlier";

export type CalendarCandidate = {
  googleAccountId: string;
  accountEmail: string;
  calendarId: string;
  primaryCalendar: boolean;
  eventId: string;
  externalKey: string;
  legacyKeys: string[];
  groupKey?: string;
  title: string;
  description?: string;
  deadline: string;
  time?: string;
  /** The event's own first local day, when it differs from `deadline`. */
  startedOn?: string;
  /** Last local day the event covers, when it spans more than one day. */
  endsOn?: string;
  allDay: boolean;
  response: ResponseStatus;
  badges: CandidateBadge[];
  externalUpdatedAt?: string;
};

export type MapContext = {
  googleAccountId: string;
  accountEmail: string;
  googleSub: string;
  calendarId: string;
  primaryCalendar: boolean;
  /** First local day of the import window (the device's "today"). */
  windowStart: string;
  now: number;
};

const EXCLUDED_EVENT_TYPES = new Set(["workingLocation", "birthday"]);

/** Calendar ids are stored per account; the primary calendar can appear as the
 *  alias "primary" or as its real id (the account email). Keys use the real
 *  id so toggling the alias never re-imports an event. */
export function canonicalCalendarId(calendarId: string, accountEmail: string): string {
  return calendarId === "primary" ? accountEmail.toLowerCase() : calendarId;
}

export function calendarExternalKey(googleSub: string, calendarId: string, eventId: string): string {
  return `${googleSub}:${calendarId}:${eventId}`;
}

/** Keys the old one-account sync wrote to `externalTaskMappings`: a bare event
 *  id for the primary calendar, `calendarId:eventId` otherwise. The bare id is
 *  checked on every account's primary calendar, since a shared event keeps its
 *  id across attendees, but never on a secondary calendar, where it could
 *  match an unrelated event. */
export function legacyCalendarKeys(calendarId: string, eventId: string, primaryCalendar: boolean): string[] {
  const scoped = `${calendarId}:${eventId}`;
  return primaryCalendar ? [eventId, scoped] : [scoped];
}

/** Splits `<sub>:<calendarId>:<eventId>`. Calendar ids contain no colons. */
export function parseCalendarExternalKey(
  key: string
): { googleSub: string; calendarId: string; eventId: string } | null {
  const parts = key.split(":");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;
  return { googleSub: parts[0], calendarId: parts[1], eventId: parts[2] };
}

export function stripHtml(input: string): string {
  return input
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

export function buildEventDescription(event: GoogleCalendarEvent): string | undefined {
  const lines: string[] = [];
  const location = event.location?.trim();
  if (location) lines.push(location);
  if (event.hangoutLink) lines.push(event.hangoutLink);
  if (event.htmlLink) lines.push(`Open in Google Calendar: ${event.htmlLink}`);
  const body = event.description ? stripHtml(event.description) : "";
  if (body) {
    if (lines.length > 0) lines.push("");
    lines.push(truncate(body, MAX_EVENT_DESCRIPTION_LENGTH));
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export function ownResponse(event: GoogleCalendarEvent): ResponseStatus {
  const self = event.attendees?.find((attendee) => attendee.self);
  const status = self?.responseStatus;
  if (status === "declined" || status === "tentative" || status === "needsAction") return status;
  if (status === "accepted" || event.organizer?.self || !self) return "accepted";
  return "needsAction";
}

function localDate(dateTime: string): string {
  return dateTime.slice(0, 10);
}

function localTime(dateTime: string): string | undefined {
  const time = dateTime.slice(11, 16);
  return isClockTime(time) ? time : undefined;
}

/** Instant used to collapse the same meeting across accounts. Parsed to epoch
 *  ms so `+05:30` and `Z` spellings of one instant match. */
export function eventGroupKey(event: GoogleCalendarEvent): string | undefined {
  if (!event.iCalUID) return undefined;
  const start = event.originalStartTime ?? event.start;
  const raw = start?.dateTime ?? start?.date;
  if (!raw) return undefined;
  const instant = Date.parse(raw);
  return Number.isNaN(instant) ? undefined : `${event.iCalUID}|${instant}`;
}

/** Maps one event to an import candidate, or null when it is not importable
 *  (cancelled, working location, birthday, or malformed). */
export function mapCalendarEvent(event: GoogleCalendarEvent, context: MapContext): CalendarCandidate | null {
  if (!event.id || event.status === "cancelled") return null;
  if (event.eventType && EXCLUDED_EVENT_TYPES.has(event.eventType)) return null;

  const allDay = Boolean(event.start?.date) && !event.start?.dateTime;
  let startDate: string;
  let time: string | undefined;
  let lastDay: string | undefined;
  let ended = false;

  if (allDay) {
    startDate = event.start!.date!;
    // All-day end dates are exclusive.
    lastDay = event.end?.date ? addDays(event.end.date, -1) : startDate;
  } else {
    const startDateTime = event.start?.dateTime;
    if (!startDateTime) return null;
    startDate = localDate(startDateTime);
    time = localTime(startDateTime);
    const endDateTime = event.end?.dateTime;
    if (endDateTime) {
      lastDay = localDate(endDateTime);
      // An event ending exactly at midnight does not cover that day.
      if (lastDay > startDate && endDateTime.slice(11, 16) === "00:00") lastDay = addDays(lastDay, -1);
      const endInstant = Date.parse(endDateTime);
      ended = !Number.isNaN(endInstant) && endInstant < context.now;
    }
  }
  if (!isIsoDate(startDate)) return null;

  const badges: CandidateBadge[] = [];
  const response = ownResponse(event);
  if (response === "declined") badges.push("declined");
  if (event.recurringEventId) badges.push("repeats");
  if (ended) badges.push("ended");

  let deadline = startDate;
  let startedOn: string | undefined;
  if (startDate < context.windowStart) {
    deadline = context.windowStart;
    time = undefined;
    startedOn = startDate;
    badges.push("started_earlier");
  }

  const calendarId = canonicalCalendarId(context.calendarId, context.accountEmail);
  const title = truncate(event.summary?.trim() || "(Untitled event)", MAX_TITLE_LENGTH);

  return {
    googleAccountId: context.googleAccountId,
    accountEmail: context.accountEmail,
    calendarId,
    primaryCalendar: context.primaryCalendar,
    eventId: event.id,
    externalKey: calendarExternalKey(context.googleSub, calendarId, event.id),
    legacyKeys: legacyCalendarKeys(calendarId, event.id, context.primaryCalendar),
    groupKey: eventGroupKey(event),
    title,
    description: buildEventDescription(event),
    deadline,
    time,
    startedOn,
    endsOn: lastDay && lastDay > startDate ? lastDay : undefined,
    allDay,
    response,
    badges,
    externalUpdatedAt: event.updated,
  };
}

const RESPONSE_RANK: Record<ResponseStatus, number> = {
  accepted: 0,
  tentative: 1,
  needsAction: 2,
  declined: 3,
};

export type CandidateGroup = {
  representative: CalendarCandidate;
  members: CalendarCandidate[];
  /** Other accounts that have the same meeting. */
  alsoIn: string[];
};

/** Collapses copies of one meeting (same iCalUID and start instant) across
 *  accounts and calendars into one row. The representative is the copy the
 *  user accepted or organizes, then tentative, needs action, declined; ties
 *  prefer a primary calendar. Without an iCalUID an event stands alone. */
export function collapseCandidates(candidates: CalendarCandidate[]): CandidateGroup[] {
  const groups = new Map<string, CalendarCandidate[]>();
  const order: string[] = [];
  for (const candidate of candidates) {
    const key = candidate.groupKey ?? `solo:${candidate.externalKey}`;
    const existing = groups.get(key);
    if (existing) {
      // The same event listed twice for one calendar adds nothing.
      if (!existing.some((member) => member.externalKey === candidate.externalKey)) {
        existing.push(candidate);
      }
    } else {
      groups.set(key, [candidate]);
      order.push(key);
    }
  }
  return order.map((key) => {
    const members = groups.get(key)!;
    const representative = [...members].sort(
      (a, b) =>
        RESPONSE_RANK[a.response] - RESPONSE_RANK[b.response] ||
        Number(b.primaryCalendar) - Number(a.primaryCalendar)
    )[0];
    const alsoIn = Array.from(
      new Set(
        members
          .filter((member) => member.accountEmail !== representative.accountEmail)
          .map((member) => member.accountEmail)
      )
    );
    return { representative, members, alsoIn };
  });
}

/** Rows start selected unless the user probably doesn't want them. */
export function selectedByDefault(badges: readonly CandidateBadge[]): boolean {
  return !badges.some((badge) => badge === "declined" || badge === "ended" || badge === "started_earlier");
}

export function compareCandidates(a: CalendarCandidate, b: CalendarCandidate): number {
  if (a.deadline !== b.deadline) return a.deadline < b.deadline ? -1 : 1;
  // All-day and carried-over rows first, then by start time.
  const at = a.time ?? "";
  const bt = b.time ?? "";
  if (at !== bt) return at < bt ? -1 : 1;
  return a.title.localeCompare(b.title);
}
