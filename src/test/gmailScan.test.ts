import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { GOOGLE_SCOPES, encryptSecret } from "../../convex/googleTokens";
import type { GmailMessage } from "../../convex/gmailScanModel";

const modules = import.meta.glob("../../convex/**/*.ts");
vi.unmock("../../convex/writeServer");

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => 200 - i)));
const OWNER = "owner-1";
// 2030-01-10 is a Thursday.
const SCAN = { today: "2030-01-10", timeZone: "Asia/Kolkata" };
const SENT_AT = Date.parse("2030-01-10T10:00:00+05:30");

type Harness = ReturnType<typeof convexTest<typeof schema>>;

async function seedAccount(
  t: Harness,
  input: { sub: string; email: string; status?: "active" | "needs_reconnect"; scopes?: string[] }
): Promise<Id<"googleAccounts">> {
  const encRefreshToken = await encryptSecret(`refresh-${input.sub}`, KEY);
  return t.run((ctx) =>
    ctx.db.insert("googleAccounts", {
      ownerTokenIdentifier: OWNER,
      googleSub: input.sub,
      email: input.email,
      encRefreshToken,
      grantedScopes: input.scopes ?? [GOOGLE_SCOPES.gmail],
      status: input.status ?? "active",
      calendarIds: ["primary"],
      createdAt: 1,
      updatedAt: 1,
    })
  );
}

function encode(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function mail(id: string, threadId: string, subject: string, body: string, to = "me@example.com"): GmailMessage {
  return {
    id,
    threadId,
    snippet: body.slice(0, 40),
    internalDate: String(SENT_AT),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: subject },
        { name: "From", value: "Alice <alice@example.com>" },
        { name: "To", value: to },
      ],
      body: { data: encode(body) },
    },
  };
}

/** Serves token refreshes, the message list, and single messages. */
function stubGmail(messages: GmailMessage[]) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "access" }), { status: 200 });
      }
      if (/\/gmail\/v1\/users\/me\/messages\?/.test(url)) {
        return new Response(
          JSON.stringify({ messages: messages.map(({ id, threadId }) => ({ id, threadId })) }),
          { status: 200 }
        );
      }
      const single = /\/gmail\/v1\/users\/me\/messages\/([^?]+)\?/.exec(url);
      if (single) {
        const found = messages.find((entry) => entry.id === decodeURIComponent(single[1]));
        return found
          ? new Response(JSON.stringify(found), { status: 200 })
          : new Response("{}", { status: 404 });
      }
      throw new Error(`unexpected fetch ${url}`);
    })
  );
  return calls;
}

const fetchedIds = (calls: string[]) =>
  calls.flatMap((url) => /\/messages\/([^?]+)\?/.exec(url)?.[1] ?? []);

async function pendingRows(t: Harness) {
  return t.run((ctx) =>
    ctx.db
      .query("reviewQueue")
      .withIndex("by_owner_status", (q) => q.eq("ownerTokenIdentifier", OWNER).eq("status", "pending"))
      .collect()
  );
}

describe("gmail scan", () => {
  beforeEach(() => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "client-id");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "client-secret");
    vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
    vi.stubEnv("GOOGLE_TOKEN_ENC_KEY", KEY);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reviews the newest message of each thread once", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    const accountId = await seedAccount(t, { sub: "sub-a", email: "me@example.com" });
    const calls = stubGmail([
      mail("m2", "t1", "Re: Report", "Can you send the report by Friday?"),
      mail("m1", "t1", "Report", "Draft attached."),
      mail("m3", "t2", "Lunch", "See you on Friday!"),
    ]);

    const first = await client.action(api.gmailScan.scan, SCAN);
    expect(first).toEqual({ added: 1, expired: 0, accountErrors: [] });
    expect(fetchedIds(calls)).toEqual(["m2", "m3"]);

    const rows = await pendingRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: "gmail",
      externalId: "gmail:sub-a:t1",
      title: "Report",
      deadline: "2030-01-11",
    });
    expect(JSON.parse(rows[0].payloadJson ?? "{}")).toEqual({
      googleAccountId: accountId,
      threadId: "t1",
      from: "Alice <alice@example.com>",
      reasons: ['"by Friday" → Fri, Jan 11', "Sent directly to you"],
    });
    const account = await t.run((ctx) => ctx.db.get(accountId));
    expect(account?.lastGmailScanAt).toBeTypeOf("number");

    calls.length = 0;
    const second = await client.action(api.gmailScan.scan, SCAN);
    expect(second.added).toBe(0);
    // The thread already in review is not fetched again.
    expect(fetchedIds(calls)).toEqual(["m3"]);
    expect(await pendingRows(t)).toHaveLength(1);
  });

  it("approves into a canonical task, and undo puts the mail back in review", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "me@example.com" });
    stubGmail([
      mail("m1", "t1", "Report", "Can you send the report by Friday?"),
      mail("m2", "t2", "Contract", "Please sign the attached contract."),
    ]);
    await client.action(api.gmailScan.scan, SCAN);
    const rows = await pendingRows(t);
    const report = rows.find((row) => row.title === "Report")!;
    const contract = rows.find((row) => row.title === "Contract")!;

    const result = await client.mutation(api.intake.approveGmail, {
      idempotencyKey: "approve-1",
      approve: [{ reviewId: report._id }],
      reject: [contract._id],
    });
    expect(result).toMatchObject({ timelineCount: 1, inboxCount: 0, rejectedCount: 1, skippedCount: 0 });
    expect(result.taskIds).toHaveLength(1);

    const task = await t.run((ctx) => ctx.db.get(result.taskIds[0]));
    expect(task).toMatchObject({ title: "Report", deadline: "2030-01-11", source: "gmail" });
    expect(task).not.toHaveProperty("status");
    const ledger = await t.run((ctx) =>
      ctx.db
        .query("importLedger")
        .withIndex("by_owner_task", (q) => q.eq("ownerTokenIdentifier", OWNER).eq("taskId", result.taskIds[0]))
        .collect()
    );
    expect(ledger).toMatchObject([{ provider: "gmail", externalKey: "gmail:sub-a:t1", decision: "imported" }]);

    // Retrying the same request does not add a second task.
    const retry = await client.mutation(api.intake.approveGmail, {
      idempotencyKey: "approve-1",
      approve: [{ reviewId: report._id }],
      reject: [contract._id],
    });
    expect(retry.taskIds).toEqual(result.taskIds);

    expect(await client.mutation(api.intake.undoImport, { taskIds: result.taskIds })).toEqual({
      removed: 1,
      kept: 0,
    });
    expect(await t.run((ctx) => ctx.db.get(result.taskIds[0]))).toBeNull();
    const restored = await t.run((ctx) => ctx.db.get(report._id));
    expect(restored?.status).toBe("pending");
    expect((await t.run((ctx) => ctx.db.get(contract._id)))?.status).toBe("rejected");
  });

  it("still undoes into review after the account was unlinked", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    const accountId = await seedAccount(t, { sub: "sub-a", email: "me@example.com" });
    stubGmail([mail("m1", "t1", "Report", "Can you send the report by Friday?")]);
    await client.action(api.gmailScan.scan, SCAN);
    const [row] = await pendingRows(t);
    await t.run((ctx) => ctx.db.delete(accountId));

    const { taskIds } = await client.mutation(api.intake.approveGmail, {
      idempotencyKey: "approve-unlinked",
      approve: [{ reviewId: row._id }],
      reject: [],
    });
    await client.mutation(api.intake.undoImport, { taskIds });
    expect((await t.run((ctx) => ctx.db.get(row._id)))?.status).toBe("pending");
  });

  it("sends a row to the Inbox when approved without a date", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "me@example.com" });
    stubGmail([mail("m1", "t1", "Report", "Can you send the report by Friday?")]);
    await client.action(api.gmailScan.scan, SCAN);
    const [row] = await pendingRows(t);

    const { taskId } = await client.mutation(api.sync.approveReviewItem, {
      reviewId: row._id,
      clearScheduledDate: true,
    });
    const task = await t.run((ctx) => ctx.db.get(taskId));
    expect(task?.deadline).toBeUndefined();
    expect(task?.source).toBe("gmail");
  });

  it("expires pending mail whose date has passed", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "me@example.com" });
    const staleId = await t.run((ctx) =>
      ctx.db.insert("reviewQueue", {
        provider: "gmail",
        sourceType: "gmail_candidate",
        externalId: "gmail:sub-a:old",
        title: "Old",
        deadline: "2030-01-05",
        status: "pending",
        ownerTokenIdentifier: OWNER,
        createdAt: 1,
        updatedAt: 1,
      })
    );
    const undatedId = await t.run((ctx) =>
      ctx.db.insert("reviewQueue", {
        provider: "gmail",
        sourceType: "gmail_candidate",
        externalId: "gmail:sub-a:undated",
        title: "Undated",
        status: "pending",
        ownerTokenIdentifier: OWNER,
        createdAt: 1,
        updatedAt: 1,
      })
    );
    stubGmail([]);

    expect(await client.action(api.gmailScan.scan, SCAN)).toEqual({ added: 0, expired: 1, accountErrors: [] });
    expect((await t.run((ctx) => ctx.db.get(undatedId)))?.status).toBe("pending");
    expect(await t.run((ctx) => ctx.db.get(staleId))).toMatchObject({
      status: "rejected",
      rejectionReason: "expired",
    });
  });

  it("reports accounts that need reconnecting and skips Calendar-only accounts", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    const stale = await seedAccount(t, { sub: "sub-a", email: "a@example.com", status: "needs_reconnect" });
    await seedAccount(t, { sub: "sub-b", email: "b@example.com", scopes: [GOOGLE_SCOPES.calendar] });
    const calls = stubGmail([]);

    expect(await client.action(api.gmailScan.scan, SCAN)).toEqual({
      added: 0,
      expired: 0,
      accountErrors: [{ accountId: stale, email: "a@example.com", kind: "reconnect" }],
    });
    expect(calls).toEqual([]);
  });
});
