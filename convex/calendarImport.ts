import { v } from "convex/values";
import { action, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./writeServer";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireTokenIdentifier } from "./authHelpers";
import { runIdempotentMutation } from "./automationIdempotency";
import { addTaskForOwner } from "./tasks";
import { capabilitiesFromScopes } from "./googleTokens";
import { GoogleReconnectRequiredError, getGoogleAccessToken } from "./googleAccounts";
import {
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_WINDOW_DAYS,
  addDays,
  canonicalCalendarId,
  collapseCandidates,
  compareCandidates,
  isClockTime,
  isIsoDate,
  legacyCalendarKeys,
  mapCalendarEvent,
  parseCalendarExternalKey,
  selectedByDefault,
  type CalendarCandidate,
  type CandidateBadge,
  type CandidateGroup,
  type GoogleCalendarEvent,
} from "./calendarImportModel";

const LOOKUP_BATCH = 500;
const MAX_CONFIRM_ITEMS = 200;
const MAX_MEMBERS_PER_ITEM = 10;
const MAX_DISMISSED = 500;
const MAX_EVENT_PAGES = 8;

const EVENT_FIELDS =
  "items(id,status,eventType,summary,description,location,hangoutLink,htmlLink,iCalUID," +
  "recurringEventId,updated,start,end,originalStartTime,organizer(self),attendees(self,responseStatus))," +
  "nextPageToken";

// ---------------------------------------------------------------------------
// Dedupe lookup
// ---------------------------------------------------------------------------

export type LookupState = "new" | "imported" | "dismissed" | "deleted";
type LookupResult = { state: LookupState; externalUpdatedAt?: string };

/** What earlier imports say about one event. A ledger or legacy mapping only
 *  counts as imported while its task document still exists; cancelled and
 *  soft-deleted tasks still count. */
async function lookupCalendarKey(
  ctx: QueryCtx | MutationCtx,
  owner: string,
  externalKey: string,
  legacyKeys: readonly string[]
): Promise<LookupResult> {
  const rows = await ctx.db
    .query("importLedger")
    .withIndex("by_owner_provider_key", (q) =>
      q.eq("ownerTokenIdentifier", owner).eq("provider", "google_calendar").eq("externalKey", externalKey)
    )
    .collect();

  let deleted = false;
  for (const row of rows) {
    if (row.decision !== "imported" || !row.taskId) continue;
    if (await ctx.db.get(row.taskId)) {
      return { state: "imported", externalUpdatedAt: row.externalUpdatedAt };
    }
    deleted = true;
  }

  for (const legacyKey of legacyKeys) {
    const mapping = await ctx.db
      .query("externalTaskMappings")
      .withIndex("by_owner_provider_external_id", (q) =>
        q.eq("ownerTokenIdentifier", owner).eq("provider", "google_calendar").eq("externalId", legacyKey)
      )
      .first();
    if (mapping && (await ctx.db.get(mapping.taskId))) {
      return { state: "imported", externalUpdatedAt: mapping.externalUpdatedAt };
    }
  }

  if (deleted) return { state: "deleted" };
  if (rows.some((row) => row.decision === "dismissed")) return { state: "dismissed" };
  return { state: "new" };
}

function legacyKeysFor(externalKey: string, account: Doc<"googleAccounts">): string[] {
  const parsed = parseCalendarExternalKey(externalKey);
  if (!parsed) return [];
  const primaryCalendar = parsed.calendarId.toLowerCase() === account.email.toLowerCase();
  return legacyCalendarKeys(parsed.calendarId, parsed.eventId, primaryCalendar);
}

export const lookup = internalQuery({
  args: {
    owner: v.string(),
    keys: v.array(v.object({ externalKey: v.string(), legacyKeys: v.array(v.string()) })),
  },
  handler: async (ctx, args): Promise<LookupResult[]> => {
    if (args.keys.length > LOOKUP_BATCH) throw new Error("Too many keys to look up");
    const results: LookupResult[] = [];
    for (const key of args.keys) {
      results.push(await lookupCalendarKey(ctx, args.owner, key.externalKey, key.legacyKeys));
    }
    return results;
  },
});

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

export type PreviewRow = {
  key: string;
  members: Array<{ googleAccountId: Id<"googleAccounts">; externalKey: string; externalUpdatedAt?: string }>;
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
  badges: CandidateBadge[];
  selected: boolean;
  externalUpdatedAt?: string;
  skippedReason?: "dismissed" | "deleted";
};

export type PreviewResult = {
  windowStart: string;
  windowEnd: string;
  days: Array<{ date: string; rows: PreviewRow[] }>;
  alreadyImported: number;
  changedSinceImport: PreviewRow[];
  skippedBefore: PreviewRow[];
  accountErrors: Array<{ accountId: Id<"googleAccounts">; email: string; kind: "reconnect" | "error" }>;
};

function toRow(group: CandidateGroup): PreviewRow {
  const rep = group.representative;
  return {
    key: rep.externalKey,
    members: group.members.map((member) => ({
      googleAccountId: member.googleAccountId as Id<"googleAccounts">,
      externalKey: member.externalKey,
      externalUpdatedAt: member.externalUpdatedAt,
    })),
    groupKey: rep.groupKey,
    title: rep.title,
    description: rep.description,
    deadline: rep.deadline,
    time: rep.time,
    startedOn: rep.startedOn,
    endsOn: rep.endsOn,
    allDay: rep.allDay,
    accountEmail: rep.accountEmail,
    alsoIn: group.alsoIn,
    badges: rep.badges,
    selected: selectedByDefault(rep.badges),
    externalUpdatedAt: rep.externalUpdatedAt,
  };
}

async function listCalendarEvents(input: {
  accessToken: string;
  calendarId: string;
  timeMin: string;
  timeMax: string;
  timeZone: string;
}): Promise<GoogleCalendarEvent[]> {
  const events: GoogleCalendarEvent[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    const params = new URLSearchParams({
      singleEvents: "true",
      orderBy: "startTime",
      showDeleted: "false",
      timeMin: input.timeMin,
      timeMax: input.timeMax,
      timeZone: input.timeZone,
      maxResults: "250",
      // Only the user's own attendee entry is needed for the response status.
      maxAttendees: "1",
      fields: EVENT_FIELDS,
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(input.calendarId)}/events?${params}`,
      { headers: { Authorization: `Bearer ${input.accessToken}` } }
    );
    if (!response.ok) {
      throw new Error(`Could not list calendar events (${response.status})`);
    }
    const payload = (await response.json()) as { items?: GoogleCalendarEvent[]; nextPageToken?: string };
    events.push(...(payload.items ?? []));
    pageToken = payload.nextPageToken;
    pages += 1;
    // A partial list would hide events from the preview without saying so.
    if (pageToken && pages >= MAX_EVENT_PAGES) {
      throw new Error("Too many calendar events in this window to preview");
    }
  } while (pageToken);
  return events;
}

function validateWindow(args: { timeMin: string; timeMax: string; timeZone: string; today: string }) {
  if (!isIsoDate(args.today)) throw new Error("Invalid date");
  const min = Date.parse(args.timeMin);
  const max = Date.parse(args.timeMax);
  if (Number.isNaN(min) || Number.isNaN(max) || max <= min) throw new Error("Invalid import window");
  if (max - min > MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000) {
    throw new Error("Import window is limited to 7 days");
  }
  if (!args.timeZone || args.timeZone.length > 64) throw new Error("Invalid time zone");
  const windowEnd = args.timeMax.slice(0, 10);
  if (!isIsoDate(windowEnd) || windowEnd <= args.today) throw new Error("Invalid import window");
  return { windowStart: args.today, windowEnd };
}

/** Lists what "Import today" or "Import next 7 days" would create, across
 *  every linked account with Calendar access. Nothing is written. One failing
 *  account is reported in `accountErrors` and never fails the preview. */
export const preview = action({
  args: {
    timeMin: v.string(),
    timeMax: v.string(),
    timeZone: v.string(),
    today: v.string(),
  },
  handler: async (ctx, args): Promise<PreviewResult> => {
    const owner = await requireTokenIdentifier(ctx);
    const { windowStart, windowEnd } = validateWindow(args);
    const now = Date.now();
    const accounts: Doc<"googleAccounts">[] = await ctx.runQuery(
      internal.googleAccounts.listOwnedAccounts,
      { owner }
    );

    const accountErrors: PreviewResult["accountErrors"] = [];
    const candidates: CalendarCandidate[] = [];
    for (const account of accounts) {
      if (!capabilitiesFromScopes(account.grantedScopes).includes("calendar")) continue;
      if (account.status === "needs_reconnect") {
        accountErrors.push({ accountId: account._id, email: account.email, kind: "reconnect" });
        continue;
      }
      try {
        const { accessToken } = await getGoogleAccessToken(ctx, owner, account._id);
        let failed = false;
        const seenCalendars = new Set<string>();
        for (const calendarId of account.calendarIds) {
          const canonical = canonicalCalendarId(calendarId, account.email);
          if (seenCalendars.has(canonical)) continue;
          seenCalendars.add(canonical);
          try {
            const events = await listCalendarEvents({
              accessToken,
              calendarId,
              timeMin: args.timeMin,
              timeMax: args.timeMax,
              timeZone: args.timeZone,
            });
            const primaryCalendar =
              calendarId === "primary" || canonical.toLowerCase() === account.email.toLowerCase();
            for (const event of events) {
              const candidate = mapCalendarEvent(event, {
                googleAccountId: account._id,
                accountEmail: account.email,
                googleSub: account.googleSub,
                calendarId,
                primaryCalendar,
                windowStart,
                now,
              });
              if (candidate && candidate.deadline < windowEnd) candidates.push(candidate);
            }
          } catch {
            failed = true;
          }
        }
        if (failed) accountErrors.push({ accountId: account._id, email: account.email, kind: "error" });
      } catch (error) {
        accountErrors.push({
          accountId: account._id,
          email: account.email,
          kind: error instanceof GoogleReconnectRequiredError ? "reconnect" : "error",
        });
      }
    }

    candidates.sort(compareCandidates);
    const groups = collapseCandidates(candidates);

    const memberKeys = groups.flatMap((group) => group.members);
    const states = new Map<string, LookupResult>();
    for (let start = 0; start < memberKeys.length; start += LOOKUP_BATCH) {
      const batch = memberKeys.slice(start, start + LOOKUP_BATCH);
      const results: LookupResult[] = await ctx.runQuery(internal.calendarImport.lookup, {
        owner,
        keys: batch.map((member) => ({ externalKey: member.externalKey, legacyKeys: member.legacyKeys })),
      });
      batch.forEach((member, index) => states.set(member.externalKey, results[index]));
    }

    const days = new Map<string, PreviewRow[]>();
    for (let date = windowStart; date < windowEnd; date = addDays(date, 1)) days.set(date, []);
    let alreadyImported = 0;
    const changedSinceImport: PreviewRow[] = [];
    const skippedBefore: PreviewRow[] = [];

    for (const group of groups) {
      const memberStates = group.members.map((member) => ({
        member,
        result: states.get(member.externalKey) ?? { state: "new" as const },
      }));
      const imported = memberStates.filter((entry) => entry.result.state === "imported");
      if (imported.length > 0) {
        alreadyImported += 1;
        const changed = imported.some(
          ({ member, result }) =>
            member.externalUpdatedAt !== undefined &&
            result.externalUpdatedAt !== undefined &&
            member.externalUpdatedAt > result.externalUpdatedAt
        );
        if (changed) changedSinceImport.push({ ...toRow(group), selected: false });
        continue;
      }
      const row = toRow(group);
      if (memberStates.some((entry) => entry.result.state === "deleted")) {
        skippedBefore.push({ ...row, selected: false, skippedReason: "deleted" });
        continue;
      }
      if (memberStates.some((entry) => entry.result.state === "dismissed")) {
        skippedBefore.push({ ...row, selected: false, skippedReason: "dismissed" });
        continue;
      }
      days.get(row.deadline)?.push(row);
    }

    return {
      windowStart,
      windowEnd,
      days: Array.from(days, ([date, rows]) => ({ date, rows })),
      alreadyImported,
      changedSinceImport,
      skippedBefore,
      accountErrors,
    };
  },
});

// ---------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------

const memberValidator = v.object({
  googleAccountId: v.id("googleAccounts"),
  externalKey: v.string(),
  externalUpdatedAt: v.optional(v.string()),
});

type ConfirmResult = {
  taskIds: Id<"tasks">[];
  timelineCount: number;
  inboxCount: number;
  skippedCount: number;
};

async function requireMemberAccount(
  ctx: MutationCtx,
  owner: string,
  accounts: Map<string, Doc<"googleAccounts">>,
  member: { googleAccountId: Id<"googleAccounts">; externalKey: string }
) {
  let account = accounts.get(member.googleAccountId);
  if (!account) {
    const loaded = await ctx.db.get(member.googleAccountId);
    if (!loaded || loaded.ownerTokenIdentifier !== owner) throw new Error("Google account not found");
    account = loaded;
    accounts.set(member.googleAccountId, account);
  }
  const parsed = parseCalendarExternalKey(member.externalKey);
  if (!parsed || parsed.googleSub !== account.googleSub) throw new Error("Invalid import item");
  return account;
}

async function ledgerRows(ctx: MutationCtx, owner: string, externalKey: string) {
  return ctx.db
    .query("importLedger")
    .withIndex("by_owner_provider_key", (q) =>
      q.eq("ownerTokenIdentifier", owner).eq("provider", "google_calendar").eq("externalKey", externalKey)
    )
    .collect();
}

/** Turns the selected preview rows into tasks and records every decision in
 *  the import ledger. Safe to retry: the idempotency key replays the first
 *  result, and each item is re-checked so a second confirm with a new key
 *  still creates nothing twice. */
export const confirm = mutation({
  args: {
    idempotencyKey: v.string(),
    items: v.array(
      v.object({
        members: v.array(memberValidator),
        groupKey: v.optional(v.string()),
        title: v.string(),
        description: v.optional(v.string()),
        deadline: v.string(),
        time: v.optional(v.string()),
        externalUpdatedAt: v.optional(v.string()),
      })
    ),
    dismissed: v.array(
      v.object({
        googleAccountId: v.id("googleAccounts"),
        externalKey: v.string(),
        groupKey: v.optional(v.string()),
        externalUpdatedAt: v.optional(v.string()),
      })
    ),
  },
  handler: async (ctx, args) => {
    const owner = await requireTokenIdentifier(ctx);
    if (args.items.length > MAX_CONFIRM_ITEMS) throw new Error("Too many events to import at once");
    if (args.dismissed.length > MAX_DISMISSED) throw new Error("Too many skipped events");
    for (const item of args.items) {
      if (item.members.length === 0 || item.members.length > MAX_MEMBERS_PER_ITEM) {
        throw new Error("Invalid import item");
      }
      if (!isIsoDate(item.deadline)) throw new Error("Invalid date");
      if (item.time !== undefined && !isClockTime(item.time)) throw new Error("Invalid time");
      if (!item.title.trim() || item.title.length > MAX_TITLE_LENGTH) throw new Error("Invalid title");
      if (item.description && item.description.length > MAX_TASK_DESCRIPTION_LENGTH) {
        throw new Error("Description is too long");
      }
    }

    const { idempotencyKey, ...request } = args;
    const { result } = await runIdempotentMutation<ConfirmResult>(ctx, {
      ownerTokenIdentifier: owner,
      idempotencyKey,
      operation: "intake.calendarConfirm",
      request,
      execute: async () => {
        const now = Date.now();
        const accounts = new Map<string, Doc<"googleAccounts">>();
        const touched = new Set<Id<"googleAccounts">>();
        const taskIds: Id<"tasks">[] = [];
        let skippedCount = 0;

        for (const item of args.items) {
          const memberAccounts = [];
          for (const member of item.members) {
            memberAccounts.push(await requireMemberAccount(ctx, owner, accounts, member));
          }
          let alreadyImported = false;
          for (const [index, member] of item.members.entries()) {
            const account = memberAccounts[index];
            const state = await lookupCalendarKey(
              ctx,
              owner,
              member.externalKey,
              legacyKeysFor(member.externalKey, account)
            );
            if (state.state === "imported") {
              alreadyImported = true;
              break;
            }
          }
          if (alreadyImported) {
            skippedCount += 1;
            continue;
          }

          const taskId = await addTaskForOwner(ctx, owner, {
            title: item.title.trim(),
            description: item.description,
            deadline: item.deadline,
            time: item.time,
            source: "gcal",
          });
          taskIds.push(taskId);

          for (const member of item.members) {
            touched.add(member.googleAccountId);
            const decision = {
              decision: "imported" as const,
              taskId,
              groupKey: item.groupKey,
              // Each copy keeps its own timestamp so a later preview compares
              // like with like when flagging changes.
              externalUpdatedAt: member.externalUpdatedAt ?? item.externalUpdatedAt,
              decidedAt: now,
            };
            const [existing, ...extra] = await ledgerRows(ctx, owner, member.externalKey);
            if (existing) {
              await ctx.db.patch(existing._id, decision);
              for (const row of extra) await ctx.db.delete(row._id);
            } else {
              await ctx.db.insert("importLedger", {
                ownerTokenIdentifier: owner,
                provider: "google_calendar",
                googleAccountId: member.googleAccountId,
                externalKey: member.externalKey,
                ...decision,
              });
            }
          }
        }

        for (const entry of args.dismissed) {
          await requireMemberAccount(ctx, owner, accounts, entry);
          const existing = await ledgerRows(ctx, owner, entry.externalKey);
          if (existing.length > 0) continue;
          await ctx.db.insert("importLedger", {
            ownerTokenIdentifier: owner,
            provider: "google_calendar",
            googleAccountId: entry.googleAccountId,
            externalKey: entry.externalKey,
            groupKey: entry.groupKey,
            decision: "dismissed",
            externalUpdatedAt: entry.externalUpdatedAt,
            decidedAt: now,
          });
        }

        for (const accountId of touched) {
          await ctx.db.patch(accountId, { lastCalendarImportAt: now, updatedAt: now });
        }

        return { taskIds, timelineCount: taskIds.length, inboxCount: 0, skippedCount };
      },
    });
    return result;
  },
});
