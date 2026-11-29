import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { GOOGLE_SCOPES, encryptSecret } from "../../convex/googleTokens";
import type { GoogleCalendarEvent } from "../../convex/calendarImportModel";

const modules = import.meta.glob("../../convex/**/*.ts");
vi.unmock("../../convex/writeServer");

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => 200 - i)));
const OWNER = "owner-1";

// Far enough ahead that nothing reads as already ended.
const WINDOW = {
  today: "2030-01-10",
  timeMin: "2030-01-10T00:00:00+05:30",
  timeMax: "2030-01-11T00:00:00+05:30",
  timeZone: "Asia/Kolkata",
};

type Harness = ReturnType<typeof convexTest>;

async function seedAccount(
  t: Harness,
  input: {
    sub: string;
    email: string;
    owner?: string;
    calendarIds?: string[];
    status?: "active" | "needs_reconnect";
  }
): Promise<Id<"googleAccounts">> {
  const encRefreshToken = await encryptSecret(`refresh-${input.sub}`, KEY);
  return t.run((ctx) =>
    ctx.db.insert("googleAccounts", {
      ownerTokenIdentifier: input.owner ?? OWNER,
      googleSub: input.sub,
      email: input.email,
      encRefreshToken,
      grantedScopes: [GOOGLE_SCOPES.calendar],
      status: input.status ?? "active",
      calendarIds: input.calendarIds ?? ["primary"],
      createdAt: 1,
      updatedAt: 1,
    })
  );
}

/** Serves token refreshes and events per `<sub>/<calendarId>`. */
function stubGoogle(
  events: Record<string, GoogleCalendarEvent[]>,
  options: { revokedSubs?: string[]; endlessSubs?: string[] } = {}
) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        const refresh = new URLSearchParams(String(init?.body ?? "")).get("refresh_token") ?? "";
        const sub = refresh.replace(/^refresh-/, "");
        if (options.revokedSubs?.includes(sub)) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        }
        return new Response(JSON.stringify({ access_token: `access-${sub}` }), { status: 200 });
      }
      const match = /\/calendar\/v3\/calendars\/([^/]+)\/events\?/.exec(url);
      if (match) {
        const headers = new Headers(init?.headers);
        const sub = (headers.get("Authorization") ?? "").replace(/^Bearer access-/, "");
        const calendarId = decodeURIComponent(match[1]);
        const nextPageToken = options.endlessSubs?.includes(sub) ? "more" : undefined;
        return new Response(
          JSON.stringify({ items: events[`${sub}/${calendarId}`] ?? [], nextPageToken }),
          { status: 200 }
        );
      }
      throw new Error(`unexpected fetch ${url}`);
    })
  );
  return calls;
}

function event(id: string, startHour: number, extra: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent {
  const hh = String(startHour).padStart(2, "0");
  const end = String(startHour + 1).padStart(2, "0");
  return {
    id,
    summary: `Event ${id}`,
    updated: "2030-01-01T00:00:00.000Z",
    start: { dateTime: `2030-01-10T${hh}:00:00+05:30` },
    end: { dateTime: `2030-01-10T${end}:00:00+05:30` },
    ...extra,
  };
}

type Client = ReturnType<Harness["withIdentity"]>;

async function previewRows(client: Client) {
  const result = await client.action(api.calendarImport.preview, WINDOW);
  return { result, rows: result.days.flatMap((day) => day.rows) };
}

async function confirmRows(
  client: Client,
  rows: Awaited<ReturnType<typeof previewRows>>["rows"],
  idempotencyKey: string,
  dismissed: Awaited<ReturnType<typeof previewRows>>["rows"] = []
) {
  return client.mutation(api.calendarImport.confirm, {
    idempotencyKey,
    items: rows.map((row) => ({
      members: row.members,
      groupKey: row.groupKey,
      title: row.title,
      description: row.description,
      deadline: row.deadline,
      time: row.time,
      externalUpdatedAt: row.externalUpdatedAt,
    })),
    dismissed: dismissed.flatMap((row) =>
      row.members.map((member) => ({
        googleAccountId: member.googleAccountId,
        externalKey: member.externalKey,
        groupKey: row.groupKey,
        externalUpdatedAt: member.externalUpdatedAt ?? row.externalUpdatedAt,
      }))
    ),
  });
}

describe("calendar import", () => {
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

  it("previews every account and collapses one meeting seen in two of them", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    await seedAccount(t, { sub: "sub-b", email: "b@example.com" });
    const meeting = { iCalUID: "standup-uid" };
    stubGoogle({
      "sub-a/primary": [
        event("standup-a", 10, { ...meeting, attendees: [{ self: true, responseStatus: "declined" }] }),
        event("dentist", 15),
      ],
      "sub-b/primary": [
        event("standup-b", 10, {
          ...meeting,
          start: { dateTime: "2030-01-10T04:30:00Z" },
          end: { dateTime: "2030-01-10T05:30:00Z" },
          attendees: [{ self: true, responseStatus: "accepted" }],
        }),
      ],
    });

    const { result, rows } = await previewRows(client);
    expect(result.windowStart).toBe("2030-01-10");
    expect(result.windowEnd).toBe("2030-01-11");
    expect(result.days.map((day) => day.date)).toEqual(["2030-01-10"]);
    expect(result.accountErrors).toEqual([]);
    expect(rows.map((row) => row.title)).toEqual(["Event standup-b", "Event dentist"]);

    const [standup] = rows;
    expect(standup.accountEmail).toBe("b@example.com");
    expect(standup.alsoIn).toEqual(["a@example.com"]);
    expect(standup.selected).toBe(true);
    expect(standup.members.map((member) => member.externalKey).sort()).toEqual([
      "sub-a:a@example.com:standup-a",
      "sub-b:b@example.com:standup-b",
    ]);

    // Nothing is written by a preview.
    expect(await t.run((ctx) => ctx.db.query("tasks").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("importLedger").collect())).toEqual([]);
  });

  it("creates canonical tasks once, even across retries and repeat confirms", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    const accountId = await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    stubGoogle({ "sub-a/primary": [event("e1", 9), event("e2", 14)] });

    const { rows } = await previewRows(client);
    const first = await confirmRows(client, rows, "confirm-1");
    expect(first.taskIds).toHaveLength(2);
    expect(first).toMatchObject({ timelineCount: 2, inboxCount: 0, skippedCount: 0 });

    const replay = await confirmRows(client, rows, "confirm-1");
    expect(replay.taskIds).toEqual(first.taskIds);

    const again = await confirmRows(client, rows, "confirm-2");
    expect(again).toMatchObject({ taskIds: [], skippedCount: 2 });

    const tasks = await t.run((ctx) => ctx.db.query("tasks").collect());
    expect(tasks).toHaveLength(2);
    const first09 = tasks.find((task) => task.title === "Event e1")!;
    expect(first09).toMatchObject({ deadline: "2030-01-10", time: "09:00", source: "gcal" });
    expect(first09.status).toBeUndefined();
    expect(first09.scheduledDate).toBeUndefined();

    const account = await t.run((ctx) => ctx.db.get(accountId));
    expect(account?.lastCalendarImportAt).toBeGreaterThan(0);

    const after = await previewRows(client);
    expect(after.rows).toEqual([]);
    expect(after.result.alreadyImported).toBe(2);
    expect(after.result.changedSinceImport).toEqual([]);
  });

  it("treats events the old sync imported as already imported, and flags later edits", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    const accountId = await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    await t.run(async (ctx) => {
      const taskId = await ctx.db.insert("tasks", {
        title: "Old import",
        status: "scheduled",
        scheduledDate: "2030-01-10",
        position: 0,
        source: "gcal",
        createdBy: OWNER,
        ownerTokenIdentifier: OWNER,
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("externalTaskMappings", {
        provider: "google_calendar",
        externalId: "legacy-evt",
        taskId,
        externalUpdatedAt: "2029-12-01T00:00:00.000Z",
        isDeleted: false,
        ownerTokenIdentifier: OWNER,
        lastSyncedAt: 1,
      });
    });
    stubGoogle({ "sub-a/primary": [event("legacy-evt", 11), event("fresh", 12)] });

    const { result, rows } = await previewRows(client);
    expect(rows.map((row) => row.title)).toEqual(["Event fresh"]);
    expect(result.alreadyImported).toBe(1);
    expect(result.changedSinceImport.map((row) => row.title)).toEqual(["Event legacy-evt"]);
    expect(result.changedSinceImport[0].selected).toBe(false);

    const outcome = await client.mutation(api.calendarImport.confirm, {
      idempotencyKey: "legacy",
      items: [
        {
          members: [{ googleAccountId: accountId, externalKey: "sub-a:a@example.com:legacy-evt" }],
          title: "Event legacy-evt",
          deadline: "2030-01-10",
        },
      ],
      dismissed: [],
    });
    expect(outcome).toMatchObject({ taskIds: [], skippedCount: 1 });
    expect(await t.run((ctx) => ctx.db.query("tasks").collect())).toHaveLength(1);
  });

  it("lists dismissed and deleted events under skipped, and undo makes them importable", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    stubGoogle({ "sub-a/primary": [event("keep", 9), event("skip", 10), event("gone", 11)] });

    const { rows } = await previewRows(client);
    const byTitle = (title: string) => rows.find((row) => row.title === title)!;
    const imported = await confirmRows(client, [byTitle("Event keep"), byTitle("Event gone")], "c1", [
      byTitle("Event skip"),
    ]);
    expect(imported.taskIds).toHaveLength(2);

    // The user deletes one imported task outright.
    const gone = (await t.run((ctx) => ctx.db.query("tasks").collect())).find((task) => task.title === "Event gone")!;
    await t.run((ctx) => ctx.db.delete(gone._id));

    const skipped = await previewRows(client);
    expect(skipped.rows).toEqual([]);
    expect(skipped.result.alreadyImported).toBe(1);
    expect(
      skipped.result.skippedBefore.map((row) => [row.title, row.skippedReason, row.selected]).sort()
    ).toEqual([
      ["Event gone", "deleted", false],
      ["Event skip", "dismissed", false],
    ]);

    const keep = (await t.run((ctx) => ctx.db.query("tasks").collect())).find((task) => task.title === "Event keep")!;
    expect(await client.mutation(api.intake.undoImport, { taskIds: [keep._id, keep._id] })).toEqual({
      removed: 1,
      kept: 0,
    });
    const reopened = await previewRows(client);
    expect(reopened.rows.map((row) => row.title)).toEqual(["Event keep"]);
    expect(reopened.result.alreadyImported).toBe(0);
  });

  it("refuses to undo tasks that were not imported or belong to someone else", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    const manualId = await client.mutation(api.tasks.addTask, { title: "Write report" });
    await expect(client.mutation(api.intake.undoImport, { taskIds: [manualId] })).rejects.toThrow(
      "Only imported tasks can be undone"
    );
    const other = t.withIdentity({ tokenIdentifier: "owner-2" });
    await expect(other.mutation(api.intake.undoImport, { taskIds: [manualId] })).rejects.toThrow("Task not found");
    expect(await t.run((ctx) => ctx.db.get(manualId))).not.toBeNull();
  });

  it("rejects items whose key belongs to a different Google account", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    const accountA = await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    const foreign = await seedAccount(t, { sub: "sub-x", email: "x@example.com", owner: "owner-2" });
    const item = (googleAccountId: Id<"googleAccounts">, externalKey: string) => ({
      idempotencyKey: `k-${externalKey}-${googleAccountId}`,
      items: [{ members: [{ googleAccountId, externalKey }], title: "Spoofed", deadline: "2030-01-10" }],
      dismissed: [],
    });

    await expect(client.mutation(api.calendarImport.confirm, item(accountA, "sub-b:b@example.com:e1"))).rejects.toThrow(
      "Invalid import item"
    );
    await expect(client.mutation(api.calendarImport.confirm, item(accountA, "e1"))).rejects.toThrow(
      "Invalid import item"
    );
    await expect(client.mutation(api.calendarImport.confirm, item(foreign, "sub-x:x@example.com:e1"))).rejects.toThrow(
      "Google account not found"
    );
    expect(await t.run((ctx) => ctx.db.query("tasks").collect())).toEqual([]);
  });

  it("reports accounts that need reconnecting without failing the preview", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    await seedAccount(t, { sub: "sub-b", email: "b@example.com", status: "needs_reconnect" });
    const revoked = await seedAccount(t, { sub: "sub-c", email: "c@example.com" });
    const calls = stubGoogle({ "sub-a/primary": [event("e1", 9)] }, { revokedSubs: ["sub-c"] });

    const { result, rows } = await previewRows(client);
    expect(rows.map((row) => row.title)).toEqual(["Event e1"]);
    expect(result.accountErrors.map((error) => [error.email, error.kind])).toEqual([
      ["b@example.com", "reconnect"],
      ["c@example.com", "reconnect"],
    ]);
    expect(calls.filter((url) => url.includes("/calendar/v3/")).length).toBe(1);
    expect((await t.run((ctx) => ctx.db.get(revoked)))?.status).toBe("needs_reconnect");
  });

  it("does not flag a grouped meeting as changed when its copies differ in timestamp", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    await seedAccount(t, { sub: "sub-b", email: "b@example.com" });
    const meeting = { iCalUID: "review-uid" };
    stubGoogle({
      "sub-a/primary": [
        event("review-a", 10, {
          ...meeting,
          updated: "2030-01-05T00:00:00.000Z",
          attendees: [{ self: true, responseStatus: "accepted" }],
        }),
      ],
      "sub-b/primary": [
        event("review-b", 10, {
          ...meeting,
          updated: "2030-01-08T00:00:00.000Z",
          attendees: [{ self: true, responseStatus: "declined" }],
        }),
      ],
    });

    const { rows } = await previewRows(client);
    expect(rows).toHaveLength(1);
    await confirmRows(client, rows, "grouped");

    const ledger = await t.run((ctx) => ctx.db.query("importLedger").collect());
    expect(Object.fromEntries(ledger.map((row) => [row.externalKey, row.externalUpdatedAt]))).toEqual({
      "sub-a:a@example.com:review-a": "2030-01-05T00:00:00.000Z",
      "sub-b:b@example.com:review-b": "2030-01-08T00:00:00.000Z",
    });

    const after = await previewRows(client);
    expect(after.result.alreadyImported).toBe(1);
    expect(after.result.changedSinceImport).toEqual([]);
  });

  it("reports an account whose window has more events than a preview can list", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    await seedAccount(t, { sub: "sub-a", email: "a@example.com" });
    await seedAccount(t, { sub: "sub-b", email: "b@example.com" });
    stubGoogle(
      { "sub-a/primary": [event("e1", 9)], "sub-b/primary": [event("busy", 10)] },
      { endlessSubs: ["sub-b"] }
    );

    const { result, rows } = await previewRows(client);
    expect(rows.map((row) => row.title)).toEqual(["Event e1"]);
    expect(result.accountErrors.map((error) => [error.email, error.kind])).toEqual([["b@example.com", "error"]]);
  });

  it("rejects windows longer than a week", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: OWNER });
    stubGoogle({});
    await expect(
      client.action(api.calendarImport.preview, { ...WINDOW, timeMax: "2030-01-20T00:00:00+05:30" })
    ).rejects.toThrow("Import window is limited to 7 days");
  });
});
