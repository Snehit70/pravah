// Pure helpers for the calendar import preview (Settings → Import from Google).

export type ImportRange = "today" | "week";

export type ImportWindow = {
  today: string;
  timeMin: string;
  timeMax: string;
  timeZone: string;
};

export type PreviewBadge = "declined" | "repeats" | "ended" | "started_earlier";

/** The preview row shape returned by `calendarImport.preview`. */
export type PreviewRowLike = {
  key: string;
  members: Array<{ googleAccountId: string; externalKey: string; externalUpdatedAt?: string }>;
  groupKey?: string;
  title: string;
  description?: string;
  deadline: string;
  time?: string;
  startedOn?: string;
  endsOn?: string;
  allDay: boolean;
  accountEmail: string;
  alsoIn: string[];
  badges: PreviewBadge[];
  selected: boolean;
  externalUpdatedAt?: string;
  skippedReason?: "dismissed" | "deleted";
};

export type PreviewLike<Row extends PreviewRowLike = PreviewRowLike> = {
  windowStart: string;
  windowEnd: string;
  days: Array<{ date: string; rows: Row[] }>;
  alreadyImported: number;
  changedSinceImport: Row[];
  skippedBefore: Row[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function localDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** RFC 3339 for local midnight of `date`, with that moment's own offset. */
function localMidnightRfc3339(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `${localDate(date)}T00:00:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Local midnight today up to local midnight one or seven days later. Each
 *  end carries its own offset, so a DST change inside the week is handled. */
export function importWindow(range: ImportRange, now: Date = new Date(), timeZone = deviceTimeZone()): ImportWindow {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (range === "today" ? 1 : 7));
  return {
    today: localDate(start),
    timeMin: localMidnightRfc3339(start),
    timeMax: localMidnightRfc3339(end),
    timeZone,
  };
}

function parseDate(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function addDays(date: string, days: number): string {
  const parsed = parseDate(date);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

export function shortDate(date: string): string {
  const parsed = parseDate(date);
  return `${MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCDate()}`;
}

/** "Today", "Tomorrow", or "Wed, Jan 12". */
export function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  return `${WEEKDAYS[parseDate(date).getUTCDay()]}, ${shortDate(date)}`;
}

/** The muted line under a row's title: time or "All day", plus its range. */
export function rowWhen(row: Pick<PreviewRowLike, "time" | "deadline" | "startedOn" | "endsOn">): string {
  const parts: string[] = [row.time ?? "All day"];
  const first = row.startedOn ?? row.deadline;
  if (row.endsOn) parts.push(`${shortDate(first)} – ${shortDate(row.endsOn)}`);
  else if (row.startedOn) parts.push(`Started ${shortDate(row.startedOn)}`);
  return parts.join(" · ");
}

export function badgeLabel(badge: PreviewBadge, row: Pick<PreviewRowLike, "startedOn">): string {
  switch (badge) {
    case "declined":
      return "Declined";
    case "repeats":
      return "Repeats";
    case "ended":
      return "Ended";
    case "started_earlier":
      return row.startedOn ? `Started ${shortDate(row.startedOn)}` : "Started earlier";
  }
}

/** "Nothing new today." or "Nothing new between Jan 10 and Jan 16." */
export function emptyMessage(windowStart: string, windowEnd: string): string {
  const last = addDays(windowEnd, -1);
  if (last === windowStart) return "Nothing new today.";
  return `Nothing new between ${shortDate(windowStart)} and ${shortDate(last)}.`;
}

export function previewRows<Row extends PreviewRowLike>(preview: PreviewLike<Row>): Row[] {
  return preview.days.flatMap((day) => day.rows);
}

/** Keys the server pre-selected. Skipped and changed rows start off. */
export function initialSelection(preview: PreviewLike): Set<string> {
  return new Set(previewRows(preview).filter((row) => row.selected).map((row) => row.key));
}

export function toggleKey(selected: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function declinedKeys(preview: PreviewLike): string[] {
  return previewRows(preview)
    .filter((row) => row.badges.includes("declined"))
    .map((row) => row.key);
}

/** Selects or clears every declined row at once. */
export function setDeclinedSelected(
  preview: PreviewLike,
  selected: ReadonlySet<string>,
  include: boolean
): Set<string> {
  const next = new Set(selected);
  for (const key of declinedKeys(preview)) {
    if (include) next.add(key);
    else next.delete(key);
  }
  return next;
}

export function multipleAccounts(preview: PreviewLike): boolean {
  const emails = new Set<string>();
  for (const row of [...previewRows(preview), ...preview.skippedBefore]) emails.add(row.accountEmail);
  return emails.size > 1;
}

export type ConfirmArgs = {
  idempotencyKey: string;
  items: Array<{
    members: Array<{ googleAccountId: string; externalKey: string; externalUpdatedAt?: string }>;
    groupKey?: string;
    title: string;
    description?: string;
    deadline: string;
    time?: string;
    externalUpdatedAt?: string;
  }>;
  dismissed: Array<{
    googleAccountId: string;
    externalKey: string;
    groupKey?: string;
    externalUpdatedAt?: string;
  }>;
};

/** Selected new and skipped rows become tasks. New rows left unselected are
 *  recorded as skipped, so the next preview lists them under "Skipped before"
 *  instead of offering them again. */
export function buildConfirmArgs(
  preview: PreviewLike,
  selected: ReadonlySet<string>,
  idempotencyKey: string
): ConfirmArgs {
  const rows = previewRows(preview);
  const chosen = [...rows, ...preview.skippedBefore].filter((row) => selected.has(row.key));
  const items = chosen.map((row) => ({
    members: row.members,
    groupKey: row.groupKey,
    title: row.title,
    description: row.description,
    // A carried-over multi-day event already sits on the first window day.
    deadline: row.deadline,
    time: row.time,
    externalUpdatedAt: row.externalUpdatedAt,
  }));
  const dismissed = rows
    .filter((row) => !selected.has(row.key))
    .flatMap((row) =>
      row.members.map((member) => ({
        googleAccountId: member.googleAccountId,
        externalKey: member.externalKey,
        groupKey: row.groupKey,
        externalUpdatedAt: member.externalUpdatedAt ?? row.externalUpdatedAt,
      }))
    );
  return { idempotencyKey, items, dismissed };
}

/** Server limits per request, mirrored from `convex/calendarImport.ts` and
 *  `convex/intake.ts`. */
export const CONFIRM_LIMITS = { items: 200, dismissed: 500, undo: 200 } as const;

export function chunk<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < values.length; start += size) chunks.push(values.slice(start, start + size));
  return chunks;
}

/** Splits one confirm into requests the server accepts. Each batch gets its
 *  own idempotency key derived from the original, so retrying after a partial
 *  failure replays the batches that already went through. */
export function splitConfirmArgs(args: ConfirmArgs): ConfirmArgs[] {
  const itemBatches = chunk(args.items, CONFIRM_LIMITS.items);
  const dismissedBatches = chunk(args.dismissed, CONFIRM_LIMITS.dismissed);
  const count = Math.max(itemBatches.length, dismissedBatches.length);
  if (count <= 1) return [args];
  return Array.from({ length: count }, (_, index) => ({
    idempotencyKey: `${args.idempotencyKey}:${index}`,
    items: itemBatches[index] ?? [],
    dismissed: dismissedBatches[index] ?? [],
  }));
}

export type ConfirmOutcome<TaskId = string> = {
  taskIds: TaskId[];
  timelineCount: number;
  inboxCount: number;
  skippedCount: number;
};

export function mergeConfirmResults<TaskId>(results: readonly ConfirmOutcome<TaskId>[]): ConfirmOutcome<TaskId> {
  return {
    taskIds: results.flatMap((result) => result.taskIds),
    timelineCount: results.reduce((sum, result) => sum + result.timelineCount, 0),
    inboxCount: results.reduce((sum, result) => sum + result.inboxCount, 0),
    skippedCount: results.reduce((sum, result) => sum + result.skippedCount, 0),
  };
}

export function selectedCount(preview: PreviewLike, selected: ReadonlySet<string>): number {
  return [...previewRows(preview), ...preview.skippedBefore].filter((row) => selected.has(row.key)).length;
}

export function addButtonLabel(count: number): string {
  if (count === 0) return "Select events to add";
  return count === 1 ? "Add 1 task" : `Add ${count} tasks`;
}

export function describeImportResult(result: {
  timelineCount: number;
  inboxCount: number;
  skippedCount: number;
}): string {
  const added = result.timelineCount + result.inboxCount;
  const tasks = added === 1 ? "1 task" : `${added} tasks`;
  let message =
    added === 0
      ? "Nothing new was added."
      : result.inboxCount === 0
        ? `Added ${tasks} to Timeline.`
        : `Added ${added}: ${result.timelineCount} on Timeline, ${result.inboxCount} in Inbox.`;
  if (result.skippedCount > 0) {
    message += ` ${result.skippedCount} ${result.skippedCount === 1 ? "was" : "were"} already imported.`;
  }
  return message;
}

export function calendarCount(
  accounts: ReadonlyArray<{ capabilities: readonly string[]; status: string; calendarIds: readonly string[] }>
): number {
  return accounts
    .filter((account) => account.capabilities.includes("calendar") && account.status === "active")
    .reduce((sum, account) => sum + account.calendarIds.length, 0);
}

export function loadingMessage(calendars: number): string {
  return calendars === 1 ? "Reading 1 calendar…" : `Reading ${calendars} calendars…`;
}
