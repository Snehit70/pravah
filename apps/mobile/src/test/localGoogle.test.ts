import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-sqlite", () => ({ openDatabaseAsync: vi.fn() }));

import { api } from "../../../../convex/_generated/api";
import type { Doc, Id } from "../../../../convex/_generated/dataModel";
import { GoogleReconnectRequiredError } from "../../../../convex/googleAccounts";
import { GOOGLE_SCOPES } from "../../../../convex/googleTokens";
import type { LocalDoc } from "../store/local/localDatabase";
import {
  linkDeviceGoogleAccountRef,
  ONE_GOOGLE_ACCOUNT,
  type DeviceGoogleAccount,
  type LocalGoogleDevice,
} from "../store/local/localGoogleOverrides";
import { openLocalStore, type OpenedLocalStore } from "../store/local/openLocalStore";
import type { LocalPersistence } from "../store/local/sqlitePersistence";

function memoryDisk(): () => Promise<LocalPersistence> {
  const docs = new Map<string, { table: string; doc: LocalDoc }>();
  return async () => ({
    deviceId: "phone",
    initialDocs: [...docs.values()].map((entry) => structuredClone(entry)),
    write(changes) {
      for (const change of changes) {
        if (change.doc) docs.set(change.id, { table: change.table, doc: structuredClone(change.doc) });
        else docs.delete(change.id);
      }
    },
    close: async () => undefined,
  });
}

type FakePhone = { signedInSub: string; forgotten: number; device: LocalGoogleDevice };

/** Stands in for the phone's Google sign-in: signed in to `signedInSub`. */
function fakePhone(signedInSub = "sub-a"): FakePhone {
  const phone: FakePhone = {
    signedInSub,
    forgotten: 0,
    device: {
      async accessToken(account: Doc<"googleAccounts">) {
        if (account.googleSub !== phone.signedInSub) throw new GoogleReconnectRequiredError(account._id);
        return `device-token-${account.googleSub}`;
      },
      async forget() {
        phone.forgotten += 1;
      },
    },
  };
  return phone;
}

const BOTH: DeviceGoogleAccount = {
  googleSub: "sub-a",
  email: "a@example.com",
  grantedScopes: ["openid", "email", GOOGLE_SCOPES.calendar, GOOGLE_SCOPES.gmail],
};

// Far enough ahead that nothing reads as already ended.
const WINDOW = {
  today: "2030-01-10",
  timeMin: "2030-01-10T00:00:00+05:30",
  timeMax: "2030-01-11T00:00:00+05:30",
  timeZone: "Asia/Kolkata",
};

const opened: OpenedLocalStore[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const result of opened.splice(0)) await result.close();
});

async function openWith(phone: FakePhone) {
  const result = await openLocalStore({ openPersistence: memoryDisk(), google: phone.device });
  opened.push(result);
  return result.runtime;
}

/** Google's APIs, answering only requests that carry the phone's token. */
function stubGoogle() {
  const seen: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    const auth = new Headers(init?.headers).get("Authorization");
    if (auth !== "Bearer device-token-sub-a") return new Response("unauthorized", { status: 401 });
    if (url.includes("/gmail/v1/users/me/messages?")) {
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    }
    if (url.includes("/calendar/v3/calendars/primary/events?")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "standup",
              summary: "Standup",
              updated: "2030-01-01T00:00:00.000Z",
              start: { dateTime: "2030-01-10T10:00:00+05:30" },
              end: { dateTime: "2030-01-10T10:30:00+05:30" },
            },
          ],
        }),
        { status: 200 },
      );
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return seen;
}

describe("local Google accounts", () => {
  it("links the phone's account once and keeps one account per device", async () => {
    const runtime = await openWith(fakePhone());

    const { accountId } = await runtime.mutation(linkDeviceGoogleAccountRef, BOTH);
    // Linking the same account again (a reconnect) updates it in place.
    const again = await runtime.mutation(linkDeviceGoogleAccountRef, { ...BOTH, email: "a2@example.com" });
    expect(again.accountId).toBe(accountId);

    const { accounts } = await runtime.query(api.googleAccounts.list, {});
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.email).toBe("a2@example.com");
    expect(accounts[0]?.capabilities).toEqual(["calendar", "gmail"]);

    await expect(
      runtime.mutation(linkDeviceGoogleAccountRef, { ...BOTH, googleSub: "sub-b", email: "b@example.com" }),
    ).rejects.toThrow(ONE_GOOGLE_ACCOUNT);
  });

  it("never opens the browser consent flow", async () => {
    const runtime = await openWith(fakePhone());
    await expect(
      runtime.action(api.googleAccounts.createLinkUrl, { capabilities: ["calendar"], returnTo: "mobile" }),
    ).rejects.toThrow(/sync/i);
  });

  it("scans Gmail with the phone's own token", async () => {
    const runtime = await openWith(fakePhone());
    await runtime.mutation(linkDeviceGoogleAccountRef, BOTH);
    const seen = stubGoogle();

    const result = await runtime.action(api.gmailScan.scan, { today: WINDOW.today, timeZone: WINDOW.timeZone });

    expect(result).toEqual({ added: 0, expired: 0, accountErrors: [] });
    expect(seen.some((url) => url.includes("/gmail/v1/"))).toBe(true);
    // No token endpoint: the phone minted the token, not a stored refresh token.
    expect(seen.some((url) => url.includes("oauth2.googleapis.com"))).toBe(false);
  });

  it("previews and imports Calendar events into local tasks", async () => {
    const runtime = await openWith(fakePhone());
    await runtime.mutation(linkDeviceGoogleAccountRef, BOTH);
    stubGoogle();

    const preview = await runtime.action(api.calendarImport.preview, WINDOW);
    expect(preview.accountErrors).toEqual([]);
    const rows = preview.days.flatMap((day) => day.rows);
    expect(rows.map((row) => row.title)).toEqual(["Standup"]);

    const outcome = await runtime.mutation(api.calendarImport.confirm, {
      idempotencyKey: "import-1",
      items: rows.map((row) => ({
        members: row.members,
        groupKey: row.groupKey,
        title: row.title,
        description: row.description,
        deadline: row.deadline,
        time: row.time,
        externalUpdatedAt: row.externalUpdatedAt,
      })),
      dismissed: [],
    });
    expect(outcome.taskIds).toHaveLength(1);
    const tasks = await runtime.query(api.tasks.listTasks, {});
    expect(tasks.map((task) => task.title)).toEqual(["Standup"]);
  });

  it("asks for a reconnect when the phone signed in to another account", async () => {
    const phone = fakePhone();
    const runtime = await openWith(phone);
    await runtime.mutation(linkDeviceGoogleAccountRef, BOTH);
    stubGoogle();
    phone.signedInSub = "sub-other";

    const preview = await runtime.action(api.calendarImport.preview, WINDOW);
    expect(preview.accountErrors).toEqual([expect.objectContaining({ email: "a@example.com", kind: "reconnect" })]);
  });

  it("unlinks the account and revokes the phone's grant", async () => {
    const phone = fakePhone();
    const runtime = await openWith(phone);
    const { accountId } = await runtime.mutation(linkDeviceGoogleAccountRef, BOTH);

    await runtime.action(api.googleAccounts.unlink, { accountId: accountId as Id<"googleAccounts"> });

    expect((await runtime.query(api.googleAccounts.list, {})).accounts).toEqual([]);
    expect(phone.forgotten).toBe(1);
  });
});
