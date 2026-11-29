import { v, type Infer } from "convex/values";
import { action, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireTokenIdentifier } from "./authHelpers";
import { capabilitiesFromScopes } from "./googleTokens";
import { GoogleReconnectRequiredError, getGoogleAccessToken } from "./googleAccounts";
import { isIsoDate } from "./calendarImportModel";
import {
  GMAIL_SCAN_QUERY,
  MAX_SCAN_MESSAGES,
  MAX_SCAN_THREADS,
  candidateFromMessage,
  gmailExternalKey,
  isValidTimeZone,
  type GmailMessage,
} from "./gmailScanModel";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const FETCH_CONCURRENCY = 10;
const MAX_EXPIRY_SCAN = 500;

type AccountError = { accountId: Id<"googleAccounts">; email: string; kind: "reconnect" | "error" };
export type ScanResult = { added: number; expired: number; accountErrors: AccountError[] };

async function gmailGet<T>(accessToken: string, path: string): Promise<T> {
  const response = await fetch(`${GMAIL_API}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new Error(`Gmail request failed (${response.status})`);
  return (await response.json()) as T;
}

/** Recent inbox threads, newest message first, one message per thread. */
async function listRecentThreads(accessToken: string): Promise<Array<{ threadId: string; messageId: string }>> {
  const params = new URLSearchParams({ q: GMAIL_SCAN_QUERY, maxResults: String(MAX_SCAN_MESSAGES) });
  const page = await gmailGet<{ messages?: Array<{ id: string; threadId: string }> }>(
    accessToken,
    `/messages?${params.toString()}`
  );
  const threads = new Map<string, string>();
  for (const message of page.messages ?? []) {
    if (!threads.has(message.threadId)) threads.set(message.threadId, message.id);
  }
  return Array.from(threads, ([threadId, messageId]) => ({ threadId, messageId }));
}

async function isKnownKey(ctx: QueryCtx, owner: string, externalKey: string): Promise<boolean> {
  const review = await ctx.db
    .query("reviewQueue")
    .withIndex("by_owner_provider_external_id", (q) =>
      q.eq("ownerTokenIdentifier", owner).eq("provider", "gmail").eq("externalId", externalKey)
    )
    .first();
  if (review) return true;
  const ledger = await ctx.db
    .query("importLedger")
    .withIndex("by_owner_provider_key", (q) =>
      q.eq("ownerTokenIdentifier", owner).eq("provider", "gmail").eq("externalKey", externalKey)
    )
    .first();
  return ledger !== null;
}

/** Which threads were already put up for review, in any state. */
export const knownKeys = internalQuery({
  args: { owner: v.string(), keys: v.array(v.string()) },
  handler: async (ctx, args) => {
    const known: boolean[] = [];
    for (const key of args.keys) known.push(await isKnownKey(ctx, args.owner, key));
    return known;
  },
});

const candidateValidator = v.object({
  googleAccountId: v.id("googleAccounts"),
  externalKey: v.string(),
  threadId: v.string(),
  title: v.string(),
  description: v.string(),
  deadline: v.optional(v.string()),
  from: v.string(),
  reasons: v.array(v.string()),
});

/** Saves new candidates as pending review rows, expires pending mail whose
 *  date has passed, and stamps the scanned accounts. */
export const storeCandidates = internalMutation({
  args: {
    owner: v.string(),
    today: v.string(),
    candidates: v.array(candidateValidator),
    scannedAccountIds: v.array(v.id("googleAccounts")),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const owned = async (accountId: Id<"googleAccounts">) => {
      const account = await ctx.db.get(accountId);
      return account?.ownerTokenIdentifier === args.owner ? account : null;
    };

    let added = 0;
    const stored = new Set<string>();
    for (const candidate of args.candidates) {
      if (stored.has(candidate.externalKey)) continue;
      if (!(await owned(candidate.googleAccountId))) continue;
      if (await isKnownKey(ctx, args.owner, candidate.externalKey)) continue;
      stored.add(candidate.externalKey);
      await ctx.db.insert("reviewQueue", {
        provider: "gmail",
        sourceType: "gmail_candidate",
        externalId: candidate.externalKey,
        title: candidate.title,
        description: candidate.description,
        deadline: candidate.deadline,
        status: "pending",
        payloadJson: JSON.stringify({
          googleAccountId: candidate.googleAccountId,
          threadId: candidate.threadId,
          from: candidate.from,
          reasons: candidate.reasons,
        }),
        ownerTokenIdentifier: args.owner,
        createdAt: now,
        updatedAt: now,
      });
      added += 1;
    }

    let expired = 0;
    // Only pending Gmail rows dated before today (rows without a date sort
    // below "" and are left out). Bounded so a long backlog stays within one
    // mutation's limits; later scans pick up the rest.
    const pending = await ctx.db
      .query("reviewQueue")
      .withIndex("by_owner_provider_status_deadline", (q) =>
        q
          .eq("ownerTokenIdentifier", args.owner)
          .eq("provider", "gmail")
          .eq("status", "pending")
          .gte("deadline", "")
          .lt("deadline", args.today)
      )
      .take(MAX_EXPIRY_SCAN);
    for (const row of pending) {
      await ctx.db.patch(row._id, {
        status: "rejected",
        rejectionReason: "expired",
        reviewedAt: now,
        updatedAt: now,
      });
      expired += 1;
    }

    for (const accountId of new Set(args.scannedAccountIds)) {
      if (await owned(accountId)) await ctx.db.patch(accountId, { lastGmailScanAt: now, updatedAt: now });
    }
    return { added, expired };
  },
});

/** Reads the last 7 days of inbox mail on every linked account with Gmail
 *  access and puts mail that looks like a task up for review. Nothing becomes
 *  a task until the user approves it. A failing account is reported in
 *  `accountErrors` and never stops the others. */
export const scan = action({
  args: { timeZone: v.string(), today: v.string() },
  handler: async (ctx, args): Promise<ScanResult> => {
    const owner = await requireTokenIdentifier(ctx);
    if (!isIsoDate(args.today)) throw new Error("Invalid date");
    if (!isValidTimeZone(args.timeZone)) throw new Error("Invalid time zone");

    const accounts: Doc<"googleAccounts">[] = await ctx.runQuery(internal.googleAccounts.listOwnedAccounts, {
      owner,
    });
    const accountErrors: AccountError[] = [];
    const candidates: Array<Infer<typeof candidateValidator>> = [];
    const scannedAccountIds: Id<"googleAccounts">[] = [];

    for (const account of accounts) {
      if (!capabilitiesFromScopes(account.grantedScopes).includes("gmail")) continue;
      if (account.status === "needs_reconnect") {
        accountErrors.push({ accountId: account._id, email: account.email, kind: "reconnect" });
        continue;
      }
      try {
        const { accessToken } = await getGoogleAccessToken(ctx, owner, account._id);
        const threads = (await listRecentThreads(accessToken)).map((thread) => ({
          ...thread,
          externalKey: gmailExternalKey(account.googleSub, thread.threadId),
        }));
        const known: boolean[] =
          threads.length === 0
            ? []
            : await ctx.runQuery(internal.gmailScan.knownKeys, {
                owner,
                keys: threads.map((thread) => thread.externalKey),
              });
        const fresh = threads.filter((_, index) => !known[index]).slice(0, MAX_SCAN_THREADS);

        let failures = 0;
        for (let start = 0; start < fresh.length; start += FETCH_CONCURRENCY) {
          const batch = fresh.slice(start, start + FETCH_CONCURRENCY);
          const messages = await Promise.all(
            batch.map(async (thread) => {
              try {
                return await gmailGet<GmailMessage>(
                  accessToken,
                  `/messages/${encodeURIComponent(thread.messageId)}?format=full`
                );
              } catch {
                failures += 1;
                return null;
              }
            })
          );
          batch.forEach((thread, index) => {
            const message = messages[index];
            if (!message) return;
            let candidate: ReturnType<typeof candidateFromMessage> = null;
            try {
              candidate = candidateFromMessage(message, {
                accountEmail: account.email,
                timeZone: args.timeZone,
                today: args.today,
              });
            } catch {
              // One malformed message must not stop the rest of the scan.
              failures += 1;
            }
            if (!candidate) return;
            candidates.push({
              ...candidate,
              googleAccountId: account._id,
              externalKey: thread.externalKey,
              threadId: thread.threadId,
            });
          });
        }
        if (failures > 0) accountErrors.push({ accountId: account._id, email: account.email, kind: "error" });
        scannedAccountIds.push(account._id);
      } catch (error) {
        accountErrors.push({
          accountId: account._id,
          email: account.email,
          kind: error instanceof GoogleReconnectRequiredError ? "reconnect" : "error",
        });
      }
    }

    const stored: { added: number; expired: number } = await ctx.runMutation(
      internal.gmailScan.storeCandidates,
      { owner, today: args.today, candidates, scannedAccountIds }
    );
    return { ...stored, accountErrors };
  },
});
