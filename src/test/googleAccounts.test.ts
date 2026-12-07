import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import { GOOGLE_SCOPES } from "../../convex/googleTokens";

const modules = import.meta.glob("../../convex/**/*.ts");
vi.unmock("../../convex/writeServer");

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => 200 - i)));

function fakeIdToken(claims: Record<string, unknown>) {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "none" })}.${encode(claims)}.sig`;
}

type TokenReply = { status?: number; body: Record<string, unknown> | string };

function stubGoogle(replies: { token?: TokenReply[]; revoke?: () => void } = {}) {
  const tokenReplies = [...(replies.token ?? [])];
  const calls: Array<{ url: string; body: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === "string" ? init.body : "";
      calls.push({ url, body });
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        const reply = tokenReplies.shift();
        if (!reply) throw new Error("unexpected token call");
        const text = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body);
        return new Response(text, { status: reply.status ?? 200 });
      }
      if (url.startsWith("https://oauth2.googleapis.com/revoke")) {
        replies.revoke?.();
        return new Response("", { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    })
  );
  return calls;
}

function linkTokenReply(sub: string, email: string, scopes: string[], refresh = `refresh-${sub}`) {
  return {
    body: {
      access_token: "access",
      refresh_token: refresh,
      id_token: fakeIdToken({ sub, email }),
      scope: ["openid", "https://www.googleapis.com/auth/userinfo.email", ...scopes].join(" "),
    },
  };
}

async function startLink(client: ReturnType<ReturnType<typeof convexTest>["withIdentity"]>, capabilities: Array<"calendar" | "gmail">) {
  const { url } = await client.action(api.googleAccounts.createLinkUrl, {
    capabilities,
    returnTo: "mobile",
  });
  return new URL(url).searchParams.get("state")!;
}

describe("linked Google accounts", () => {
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

  it("links any number of accounts and never exposes tokens", { timeout: 15_000 }, async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: "owner-1" });
    const calls = stubGoogle({
      token: [
        linkTokenReply("sub-a", "a@example.com", [GOOGLE_SCOPES.calendar]),
        linkTokenReply("sub-b", "b@example.com", [GOOGLE_SCOPES.calendar, GOOGLE_SCOPES.gmail]),
      ],
    });

    const first = await t.fetch(`/google/link/callback?state=${await startLink(client, ["calendar"])}&code=c1`);
    expect(first.status).toBe(200);
    expect(first.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await first.text()).toContain("pravah://sync/linked?status=ok");
    const second = await t.fetch(`/google/link/callback?state=${await startLink(client, ["calendar", "gmail"])}&code=c2`);
    expect(second.status).toBe(200);

    const exchange = new URLSearchParams(calls[0].body);
    expect(exchange.get("redirect_uri")).toBe("https://test.convex.site/google/link/callback");
    expect(exchange.get("code_verifier")).toBeTruthy();

    const { accounts } = await client.query(api.googleAccounts.list, {});
    expect(accounts.map((a) => [a.email, a.capabilities, a.calendarIds])).toEqual([
      ["a@example.com", ["calendar"], ["primary"]],
      ["b@example.com", ["calendar", "gmail"], ["primary"]],
    ]);
    expect(JSON.stringify(accounts)).not.toContain("refresh");

    const stored = await t.run((ctx) => ctx.db.query("googleAccounts").collect());
    expect(stored[0].encRefreshToken).toMatch(/^v1:/);
    expect(stored[0].encRefreshToken).not.toContain("refresh-sub-a");

    const other = t.withIdentity({ tokenIdentifier: "owner-2" });
    expect((await other.query(api.googleAccounts.list, {})).accounts).toEqual([]);
  });

  it("rejects unknown and replayed state without touching Google", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: "owner-1" });
    const calls = stubGoogle({ token: [linkTokenReply("sub-a", "a@example.com", [GOOGLE_SCOPES.calendar])] });
    const state = await startLink(client, ["calendar"]);

    expect((await t.fetch(`/google/link/callback?state=forged&code=c`)).status).toBe(400);
    expect((await t.fetch(`/google/link/callback?state=${state}&code=c`)).status).toBe(200);
    const replay = await t.fetch(`/google/link/callback?state=${state}&code=c`);
    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain("expired");
    expect(calls.filter((c) => c.url.includes("/token"))).toHaveLength(1);
  });

  it("reports a cancelled consent and leaves no account behind", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: "owner-1" });
    stubGoogle();
    const state = await startLink(client, ["gmail"]);
    const response = await t.fetch(`/google/link/callback?state=${state}&error=access_denied`);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("cancelled");
    expect((await client.query(api.googleAccounts.list, {})).accounts).toEqual([]);
  });

  it("re-linking the same Google account updates it instead of duplicating", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: "owner-1" });
    stubGoogle({
      token: [
        linkTokenReply("sub-a", "a@example.com", [GOOGLE_SCOPES.calendar]),
        linkTokenReply("sub-a", "a@example.com", [GOOGLE_SCOPES.calendar, GOOGLE_SCOPES.gmail], "refresh-new"),
      ],
    });
    await t.fetch(`/google/link/callback?state=${await startLink(client, ["calendar"])}&code=c1`);
    const [account] = (await client.query(api.googleAccounts.list, {})).accounts;
    await client.mutation(api.googleAccounts.setCalendars, {
      accountId: account._id,
      calendarIds: ["primary", "work@group.calendar.google.com"],
    });
    await t.fetch(`/google/link/callback?state=${await startLink(client, ["gmail"])}&code=c2`);

    const { accounts } = await client.query(api.googleAccounts.list, {});
    expect(accounts).toHaveLength(1);
    expect(accounts[0].capabilities).toEqual(["calendar", "gmail"]);
    expect(accounts[0].calendarIds).toEqual(["primary", "work@group.calendar.google.com"]);
  });

  it("marks an account for reconnect when Google rejects its refresh token", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: "owner-1" });
    stubGoogle({
      token: [
        linkTokenReply("sub-a", "a@example.com", [GOOGLE_SCOPES.calendar]),
        { status: 400, body: { error: "invalid_grant" } },
      ],
    });
    await t.fetch(`/google/link/callback?state=${await startLink(client, ["calendar"])}&code=c1`);
    const [account] = (await client.query(api.googleAccounts.list, {})).accounts;

    await expect(
      client.action(api.googleAccounts.listCalendars, { accountId: account._id })
    ).rejects.toThrow("reconnected");
    const [after] = (await client.query(api.googleAccounts.list, {})).accounts;
    expect(after.status).toBe("needs_reconnect");
  });

  it("unlinks by revoking at Google and deleting the account", async () => {
    const t = convexTest(schema, modules);
    const client = t.withIdentity({ tokenIdentifier: "owner-1" });
    const revoke = vi.fn();
    const calls = stubGoogle({
      token: [linkTokenReply("sub-a", "a@example.com", [GOOGLE_SCOPES.calendar])],
      revoke,
    });
    await t.fetch(`/google/link/callback?state=${await startLink(client, ["calendar"])}&code=c1`);
    const [account] = (await client.query(api.googleAccounts.list, {})).accounts;

    const stranger = t.withIdentity({ tokenIdentifier: "owner-2" });
    await expect(stranger.action(api.googleAccounts.unlink, { accountId: account._id })).rejects.toThrow("not found");

    await client.action(api.googleAccounts.unlink, { accountId: account._id });
    expect(revoke).toHaveBeenCalledOnce();
    expect(new URLSearchParams(calls.at(-1)!.body).get("token")).toBe("refresh-sub-a");
    expect((await client.query(api.googleAccounts.list, {})).accounts).toEqual([]);
  });
});
