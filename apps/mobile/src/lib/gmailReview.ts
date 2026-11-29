// Pure helpers for Gmail review (Settings → Import from Google).

import { importWindow, shortDate } from "./calendarImport";
import { addDays, nextLaterThisWeek, toIsoDate } from "./dates";

export type ReviewChoice = "suggested" | "today" | "tomorrow" | "later" | "inbox";

export type ReviewItemLike = {
  _id: string;
  title: string;
  description?: string;
  scheduledDate?: string;
  deadline?: string;
  payloadJson?: string;
};

export type ScanResultLike = {
  added: number;
  expired: number;
  accountErrors: ReadonlyArray<{ email: string; kind: "reconnect" | "error" }>;
};

/** The sender and the reasons the scan flagged this mail. Older rows carry
 *  neither. */
export function parseReviewPayload(payloadJson: string | undefined): { from?: string; reasons: string[] } {
  if (!payloadJson) return { reasons: [] };
  try {
    const parsed = JSON.parse(payloadJson) as { from?: unknown; reasons?: unknown };
    return {
      from: typeof parsed.from === "string" && parsed.from.trim() ? parsed.from.trim() : undefined,
      reasons: Array.isArray(parsed.reasons)
        ? parsed.reasons.filter((reason): reason is string => typeof reason === "string")
        : [],
    };
  } catch {
    return { reasons: [] };
  }
}

/** "Alice Smith <alice@example.com>" → "Alice Smith". */
export function senderName(from: string): string {
  const named = /^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/.exec(from);
  if (named) return named[1].trim();
  return from.replace(/[<>]/g, "").trim();
}

/** The snippet part of a review row's description, without the sender line
 *  and Gmail link the scan puts first. */
export function reviewSnippet(description: string | undefined): string | undefined {
  if (!description) return undefined;
  const lines = description.split("\n");
  let start = 0;
  if (/^From\s/.test(lines[start] ?? "")) start += 1;
  if (/^https:\/\/mail\.google\.com\//.test(lines[start] ?? "")) start += 1;
  const text = lines.slice(start).join("\n").trim();
  return text || undefined;
}

/** The Gmail link in a scanned row's description, if any. */
export function reviewLink(description: string | undefined): string | undefined {
  return description?.split("\n").find((line) => /^https:\/\/mail\.google\.com\//.test(line));
}

export function suggestedDate(item: Pick<ReviewItemLike, "scheduledDate" | "deadline">): string | undefined {
  return item.scheduledDate ?? item.deadline;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The date chips for one row. "Suggested" leads when the mail named a date
 *  that the other chips don't already cover. */
export function reviewChoices(
  item: Pick<ReviewItemLike, "scheduledDate" | "deadline">,
  now: Date = new Date()
): Array<{ value: ReviewChoice; label: string; date: string | null }> {
  const later = nextLaterThisWeek(now);
  const choices: Array<{ value: ReviewChoice; label: string; date: string | null }> = [
    { value: "today", label: "Today", date: toIsoDate(now) },
    { value: "tomorrow", label: "Tomorrow", date: toIsoDate(addDays(now, 1)) },
    { value: "later", label: `Later, ${WEEKDAYS[later.getDay()]}`, date: toIsoDate(later) },
    { value: "inbox", label: "Inbox", date: null },
  ];
  const suggested = suggestedDate(item);
  if (suggested && !choices.some((choice) => choice.date === suggested)) {
    choices.unshift({ value: "suggested", label: shortDate(suggested), date: suggested });
  }
  return choices;
}

/** Which chip starts selected: the suggested date when there is one, else
 *  the Inbox. */
export function defaultChoice(
  item: Pick<ReviewItemLike, "scheduledDate" | "deadline">,
  now: Date = new Date()
): ReviewChoice {
  const suggested = suggestedDate(item);
  if (!suggested) return "inbox";
  return reviewChoices(item, now).find((choice) => choice.date === suggested)?.value ?? "inbox";
}

/** The date a row is approved with: a day, or null for the Inbox. */
export function choiceDate(
  item: Pick<ReviewItemLike, "scheduledDate" | "deadline">,
  choice: ReviewChoice | undefined,
  now: Date = new Date()
): string | null {
  const picked = choice ?? defaultChoice(item, now);
  return reviewChoices(item, now).find((option) => option.value === picked)?.date ?? null;
}

export const MAX_REVIEW_BATCH = 100;

export function buildApproveArgs(
  items: readonly ReviewItemLike[],
  choices: Readonly<Record<string, ReviewChoice>>,
  idempotencyKey: string,
  now: Date = new Date()
): { idempotencyKey: string; approve: Array<{ reviewId: string; deadline: string | null }>; reject: string[] } {
  return {
    idempotencyKey,
    approve: items.slice(0, MAX_REVIEW_BATCH).map((item) => ({
      reviewId: item._id,
      deadline: choiceDate(item, choices[item._id], now),
    })),
    reject: [],
  };
}

export function scanArgs(now: Date = new Date()): { today: string; timeZone: string } {
  const { today, timeZone } = importWindow("today", now);
  return { today, timeZone };
}

export function gmailAccountCount(
  accounts: ReadonlyArray<{ capabilities: readonly string[]; status: string }>
): number {
  return accounts.filter((account) => account.capabilities.includes("gmail") && account.status === "active").length;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function describeScanResult(result: ScanResultLike): string {
  const parts: string[] = [
    result.added > 0 ? `Found ${plural(result.added, "email", "emails")} to review.` : "No new mail to review.",
  ];
  const reconnect = result.accountErrors.filter((error) => error.kind === "reconnect");
  const failed = result.accountErrors.filter((error) => error.kind === "error");
  if (reconnect.length > 0) parts.push(`Reconnect ${reconnect.map((error) => error.email).join(", ")}.`);
  if (failed.length > 0) parts.push(`Could not read ${failed.map((error) => error.email).join(", ")}.`);
  return parts.join(" ");
}

export function describeApproveResult(result: { timelineCount: number; inboxCount: number }): string {
  const added = result.timelineCount + result.inboxCount;
  if (added === 0) return "Nothing new was added.";
  if (result.inboxCount === 0) return `Added ${plural(added, "task", "tasks")} to Timeline.`;
  if (result.timelineCount === 0) return `Added ${plural(added, "task", "tasks")} to Inbox.`;
  return `Added ${added}: ${result.timelineCount} on Timeline, ${result.inboxCount} in Inbox.`;
}

export function scanLabel(lastScanAt: number | undefined, now: number = Date.now()): string | undefined {
  return lastRunLabel("Scanned", lastScanAt, now);
}

/** "Imported 2 hours ago" style label for the last time a source ran. */
export function lastRunLabel(verb: string, at: number | undefined, now: number = Date.now()): string | undefined {
  if (!at) return undefined;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return `${verb} just now`;
  if (minutes < 60) return `${verb} ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${verb} ${plural(hours, "hour", "hours")} ago`;
  return `${verb} ${plural(Math.round(hours / 24), "day", "days")} ago`;
}
