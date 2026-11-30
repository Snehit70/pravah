import * as chrono from "chrono-node";
import { addDays } from "./calendarImportModel";

/** Pure Gmail-scan rules: which recent mail looks like a task, and what the
 *  review row says about it. No I/O here, so the rules are tested directly. */

/** No category filters: course and mailing-list mail (often in Forums or
 *  Promotions) carries real deadlines. Everything goes to review instead. */
export const GMAIL_SCAN_QUERY = "in:inbox newer_than:7d -from:me";
export const MAX_SCAN_MESSAGES = 100;
export const MAX_SCAN_THREADS = 100;
export const MAX_DAYS_AHEAD = 60;

const MAX_TITLE_LENGTH = 120;
const MAX_SNIPPET_LENGTH = 300;
const MAX_BODY_CHARS = 4000;

export type GmailHeader = { name: string; value: string };
export type GmailMessagePart = {
  mimeType?: string;
  headers?: GmailHeader[];
  body?: { data?: string };
  parts?: GmailMessagePart[];
};
export type GmailMessage = {
  id: string;
  threadId: string;
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
};

export type GmailCandidate = {
  title: string;
  description: string;
  deadline?: string;
  from: string;
  reasons: string[];
};

export function gmailExternalKey(googleSub: string, threadId: string): string {
  return `gmail:${googleSub}:${threadId}`;
}

export function header(message: GmailMessage, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return message.payload?.headers?.find((entry) => entry.name.toLowerCase() === wanted)?.value;
}

function decodeBase64Url(data: string): string {
  const base64 = data.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "="));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (ENTITIES[lower]) return ENTITIES[lower];
    if (!lower.startsWith("#")) return match;
    const code = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    // Out-of-range numbers would make fromCodePoint throw; leave them as is.
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

export function stripHtml(html: string): string {
  const text = html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    // Quoted replies go before closing tags turn into line breaks.
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n");
}

function findPart(part: GmailMessagePart | undefined, mimeType: string): GmailMessagePart | undefined {
  if (!part) return undefined;
  if (part.mimeType === mimeType && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, mimeType);
    if (found) return found;
  }
  return undefined;
}

/** The message body as plain text: text/plain when present, else text/html
 *  with tags stripped. */
export function messageText(message: GmailMessage): string {
  const plain = findPart(message.payload, "text/plain");
  if (plain?.body?.data) return decodeBase64Url(plain.body.data);
  const html = findPart(message.payload, "text/html");
  if (html?.body?.data) return stripHtml(decodeBase64Url(html.body.data));
  return "";
}

/** Drops quoted replies and forwarded text, so a date someone else wrote in
 *  an earlier message doesn't count. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (/^on\b.*\bwrote:$/i.test(line)) break;
    if (/^on\b/i.test(line) && /\bwrote:$/i.test(lines[index + 1]?.trim() ?? "")) break;
    if (/^-{2,}\s*(original|forwarded) message/i.test(line)) break;
    if (/^_{5,}$/.test(line)) break;
    if (/^from:\s/i.test(line) && kept.length > 0) break;
    if (/^--$/.test(line)) break;
    if (line.startsWith(">")) continue;
    kept.push(lines[index]);
  }
  return kept.join("\n").trim();
}

export function cleanSubject(subject: string | undefined): string {
  let title = (subject ?? "").trim();
  for (;;) {
    const next = title.replace(/^((re|fwd?|fw|aw|sv)\s*:\s*|\[[^\]]*\]\s*)/i, "");
    if (next === title) break;
    title = next.trim();
  }
  if (!title) return "(No subject)";
  return title.length > MAX_TITLE_LENGTH ? `${title.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…` : title;
}

export function addressesIn(value: string | undefined): string[] {
  return (value ?? "").toLowerCase().match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? [];
}

export function isBulk(message: GmailMessage): boolean {
  if (header(message, "List-Unsubscribe")) return true;
  if (/\b(bulk|list|junk)\b/i.test(header(message, "Precedence") ?? "")) return true;
  const from = addressesIn(header(message, "From"))[0] ?? "";
  return /(^|[.+-])(no-?reply|do-?not-?reply|notifications?|mailer-daemon)@/i.test(from) || /^no-?reply/i.test(from);
}

const DEADLINE_SIGNAL =
  /\b(due|deadline|no later than|rsvp|respond by|expires?|expiring|last day|submit|payment|invoice|renew|renewal|register by|action required)\b/i;
/** Words that only count right before a date: "by Friday", "before Dec 4". */
const ADJACENT_SIGNAL = /\b(by|before|until|due|on or before)\s+(the\s+)?$/i;
const REQUEST_PHRASE = /\b(action required|please (reply|respond|confirm|review|sign|complete))\b/i;

/** The message's moment as wall-clock time in `timeZone`, written as UTC.
 *  chrono then resolves "tomorrow" and "Friday" against the user's own day. */
function wallClock(instantMs: number, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")));
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function dateLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

type DateHit = { date: string; text: string; before: string; sentence: string };

function sentenceAround(text: string, start: number, end: number): string {
  const head = text.slice(0, start);
  const from = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "), head.lastIndexOf("\n"));
  const tail = text.slice(end);
  const stops = [tail.indexOf(". "), tail.indexOf("! "), tail.indexOf("? "), tail.indexOf("\n")].filter((i) => i >= 0);
  const to = stops.length > 0 ? end + Math.min(...stops) : text.length;
  return text.slice(from + 1, to + 1).trim();
}

/** A match only counts when it names a real day: a month or weekday name,
 *  today/tomorrow, a numeric date, or an ordinal day. This drops chrono's
 *  loose reads such as "the Week" (as in "Week 8") or "59 Hrs". */
const REAL_DATE =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|\b(today|tonight|tomorrow)\b|\d{1,2}[/.-]\d{1,2}|\b\d{1,2}(st|nd|rd|th)\b/i;
/** Numeric dates like 05/12/2026, which are read day-first (05 = day). */
const NUMERIC_DATE = /^\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?/;

function findDates(text: string, reference: Date, today: string): DateHit[] {
  const latest = addDays(today, MAX_DAYS_AHEAD);
  const options = { instant: reference, timezone: 0 };
  const hits: DateHit[] = [];
  for (const result of chrono.parse(text, options, { forwardDate: true })) {
    if (!REAL_DATE.test(result.text)) continue;
    // chrono's default parser is month-first; numeric dates here are day-first.
    const start = NUMERIC_DATE.test(result.text.trim())
      ? (chrono.en.GB.parse(result.text, options, { forwardDate: true })[0]?.start ?? result.start)
      : result.start;
    if (!start.isCertain("day") && !start.isCertain("weekday") && !start.isCertain("month")) continue;
    if (/^(right )?now$/i.test(result.text.trim())) continue;
    const date = `${start.get("year")}-${pad(start.get("month") ?? 1)}-${pad(start.get("day") ?? 1)}`;
    if (date < today || date > latest) continue;
    hits.push({
      date,
      text: result.text.trim(),
      before: text.slice(Math.max(0, result.index - 24), result.index),
      sentence: sentenceAround(text, result.index, result.index + result.text.length),
    });
  }
  return hits;
}

/** Scores one message. Any upcoming date makes it a candidate, preferring a
 *  date with a deadline word next to it. Without a date, a direct request
 *  ("please confirm") counts. Mailing-list mail is not filtered out, only
 *  labelled, so the user decides in review. */
export function scoreMessage(input: {
  subject: string;
  body: string;
  bulk: boolean;
  sentDirectly: boolean;
  messageAt: number;
  timeZone: string;
  today: string;
}): { deadline?: string; reasons: string[] } | null {
  const reference = wallClock(input.messageAt, input.timeZone);
  const subjectSignal = DEADLINE_SIGNAL.exec(input.subject)?.[0];
  const extra = [
    ...(input.sentDirectly ? ["Sent directly to you"] : []),
    ...(input.bulk ? ["From a mailing list"] : []),
  ];

  const hits = [input.subject, input.body.slice(0, MAX_BODY_CHARS)].flatMap((text) =>
    findDates(text, reference, input.today).map((hit) => {
      const adjacent = ADJACENT_SIGNAL.exec(hit.before)?.[1];
      const signal = adjacent ?? DEADLINE_SIGNAL.exec(hit.sentence)?.[0] ?? subjectSignal;
      return { hit, adjacent, signal };
    })
  );
  const best = hits.find((entry) => entry.signal) ?? hits[0];
  if (best) {
    const { hit, adjacent, signal } = best;
    const quote = adjacent ? `${adjacent} ${hit.text}` : hit.text;
    const reasons = [`"${quote}" → ${dateLabel(hit.date)}`];
    if (signal && !adjacent) reasons.push(`Mentions "${signal.toLowerCase()}"`);
    return { deadline: hit.date, reasons: [...reasons, ...extra] };
  }

  const request = REQUEST_PHRASE.exec(input.subject) ?? REQUEST_PHRASE.exec(input.body.slice(0, MAX_BODY_CHARS));
  if (!request) return null;
  return { reasons: [`Asks: "${request[0].toLowerCase()}"`, ...extra] };
}

/** Turns a fetched message into a review candidate, or null when it doesn't
 *  look like a task. */
export function candidateFromMessage(
  message: GmailMessage,
  context: { accountEmail: string; timeZone: string; today: string }
): GmailCandidate | null {
  const subject = cleanSubject(header(message, "Subject"));
  const from = (header(message, "From") ?? "").trim();
  const body = stripQuoted(messageText(message));
  const account = context.accountEmail.toLowerCase();
  const sentDirectly = addressesIn(header(message, "To")).includes(account);
  const messageAt = Number(message.internalDate) || Date.now();

  const scored = scoreMessage({
    subject,
    body,
    bulk: isBulk(message),
    sentDirectly,
    messageAt,
    timeZone: context.timeZone,
    today: context.today,
  });
  if (!scored) return null;

  const snippet = decodeEntities(message.snippet ?? "").slice(0, MAX_SNIPPET_LENGTH);
  const link = `https://mail.google.com/mail/?authuser=${encodeURIComponent(context.accountEmail)}#all/${message.threadId}`;
  const description = [from ? `From ${from}` : null, link, snippet ? `\n${snippet}` : null]
    .filter((line): line is string => line !== null)
    .join("\n");

  return { title: subject, description, deadline: scored.deadline, from, reasons: scored.reasons };
}
