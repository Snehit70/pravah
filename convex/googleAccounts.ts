import { v } from "convex/values";
import { action, internalQuery, query } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation } from "./writeServer";
import { requireTokenIdentifier } from "./authHelpers";
import { getPrimarySiteUrl } from "./origins";
import {
  GOOGLE_LINK_CALLBACK_PATH,
  LINK_SESSION_TTL_MS,
  buildGoogleAuthorizeUrl,
  capabilitiesFromScopes,
  decodeIdTokenClaims,
  decryptSecret,
  describeGoogleLinkError,
  encryptSecret,
  escapeHtml,
  pkceChallenge,
  randomUrlSafeToken,
  scopesForCapabilities,
  sha256Hex,
} from "./googleTokens";

function readEnv(): Record<string, string | undefined> {
  return (
    (globalThis as typeof globalThis & {
      process?: { env?: Record<string, string | undefined> };
    }).process?.env ?? {}
  );
}

function requireGoogleClient() {
  const env = readEnv();
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET;
  const siteUrl = env.CONVEX_SITE_URL?.trim();
  if (!clientId || !clientSecret || !siteUrl) {
    throw new Error("Google linking is not configured on this deployment");
  }
  return {
    clientId,
    clientSecret,
    redirectUri: `${siteUrl.replace(/\/$/, "")}${GOOGLE_LINK_CALLBACK_PATH}`,
  };
}

function tokenKey() {
  return readEnv().GOOGLE_TOKEN_ENC_KEY;
}

const capabilityValidator = v.union(v.literal("calendar"), v.literal("gmail"));
const MAX_CALENDARS_PER_ACCOUNT = 50;

/** Thrown when Google rejects an account's refresh token. Callers report the
 *  account as needing reconnect instead of failing a whole multi-account run. */
export class GoogleReconnectRequiredError extends Error {
  readonly accountId: Id<"googleAccounts">;

  constructor(accountId: Id<"googleAccounts">) {
    super("Google account needs to be reconnected");
    this.name = "GoogleReconnectRequiredError";
    this.accountId = accountId;
  }
}

function publicAccount(account: Doc<"googleAccounts">) {
  return {
    _id: account._id,
    email: account.email,
    capabilities: capabilitiesFromScopes(account.grantedScopes),
    status: account.status,
    calendarIds: account.calendarIds,
    lastCalendarImportAt: account.lastCalendarImportAt,
    lastGmailScanAt: account.lastGmailScanAt,
    lastError: account.lastError,
    createdAt: account.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export const list = query({
  args: {},
  handler: async (ctx) => {
    const owner = await requireTokenIdentifier(ctx);
    const accounts = await ctx.db
      .query("googleAccounts")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", owner))
      .collect();
    const legacyIntegration = await ctx.db
      .query("integrations")
      .withIndex("by_owner_provider", (q) =>
        q.eq("ownerTokenIdentifier", owner).eq("provider", "google_calendar")
      )
      .first();
    accounts.sort((a, b) => a.createdAt - b.createdAt);
    return {
      accounts: accounts.map(publicAccount),
      legacyIntegration: legacyIntegration !== null,
    };
  },
});

/** Starts linking (or reconnecting) a Google account. Returns the Google
 *  consent URL; the client opens it in the system browser. */
export const createLinkUrl = action({
  args: {
    capabilities: v.array(capabilityValidator),
    accountId: v.optional(v.id("googleAccounts")),
    returnTo: v.union(v.literal("mobile"), v.literal("web")),
  },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const owner = await requireTokenIdentifier(ctx);
    if (args.capabilities.length === 0) {
      throw new Error("Choose Calendar, Gmail, or both");
    }
    const client = requireGoogleClient();
    const existing = args.accountId
      ? await ctx.runQuery(internal.googleAccounts.getOwnedAccount, {
          owner,
          accountId: args.accountId,
        })
      : null;
    // Reconnecting keeps whatever the account already had and adds the rest.
    const capabilities = Array.from(
      new Set([
        ...args.capabilities,
        ...(existing ? capabilitiesFromScopes(existing.grantedScopes) : []),
      ])
    );
    const scopes = scopesForCapabilities(capabilities);
    const state = randomUrlSafeToken();
    const codeVerifier = randomUrlSafeToken(48);
    await ctx.runMutation(internal.googleAccounts.storeLinkSession, {
      owner,
      stateHash: await sha256Hex(state),
      codeVerifier,
      requestedScopes: scopes,
      returnTo: args.returnTo,
    });
    return {
      url: buildGoogleAuthorizeUrl({
        clientId: client.clientId,
        redirectUri: client.redirectUri,
        state,
        codeChallenge: await pkceChallenge(codeVerifier),
        scopes,
        loginHint: existing?.email,
      }),
    };
  },
});

export const setCalendars = mutation({
  args: {
    accountId: v.id("googleAccounts"),
    calendarIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const owner = await requireTokenIdentifier(ctx);
    const account = await ctx.db.get(args.accountId);
    if (!account || account.ownerTokenIdentifier !== owner) {
      throw new Error("Google account not found");
    }
    const calendarIds = Array.from(
      new Set(args.calendarIds.map((id) => id.trim()).filter((id) => id.length > 0))
    );
    if (calendarIds.length > MAX_CALENDARS_PER_ACCOUNT) {
      throw new Error(`Choose at most ${MAX_CALENDARS_PER_ACCOUNT} calendars`);
    }
    await ctx.db.patch(account._id, { calendarIds, updatedAt: Date.now() });
  },
});

export const listCalendars = action({
  args: { accountId: v.id("googleAccounts") },
  handler: async (
    ctx,
    args
  ): Promise<Array<{ id: string; summary: string; primary: boolean; selected: boolean }>> => {
    const owner = await requireTokenIdentifier(ctx);
    const { accessToken, account } = await getGoogleAccessToken(ctx, owner, args.accountId);
    const calendars: Array<{ id: string; summary: string; primary: boolean; selected: boolean }> = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        minAccessRole: "reader",
        showDeleted: "false",
        maxResults: "250",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const response = await fetch(
        `https://www.googleapis.com/calendar/v3/users/me/calendarList?${params}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!response.ok) {
        throw new Error(`Could not list calendars (${response.status})`);
      }
      const payload = (await response.json()) as {
        items?: Array<{ id?: string; summary?: string; summaryOverride?: string; primary?: boolean }>;
        nextPageToken?: string;
      };
      for (const item of payload.items ?? []) {
        if (!item.id) continue;
        const primary = Boolean(item.primary);
        calendars.push({
          id: item.id,
          summary: (item.summaryOverride ?? item.summary)?.trim() || item.id,
          primary,
          selected:
            account.calendarIds.includes(item.id) ||
            (primary && account.calendarIds.includes("primary")),
        });
      }
      pageToken = payload.nextPageToken;
    } while (pageToken);
    calendars.sort((a, b) => Number(b.primary) - Number(a.primary) || a.summary.localeCompare(b.summary));
    return calendars;
  },
});

/** Revokes the account's grant at Google (best effort) and forgets it.
 *  Tasks already imported from it stay. */
export const unlink = action({
  args: { accountId: v.id("googleAccounts") },
  handler: async (ctx, args): Promise<void> => {
    const owner = await requireTokenIdentifier(ctx);
    const account = await ctx.runQuery(internal.googleAccounts.getOwnedAccount, {
      owner,
      accountId: args.accountId,
    });
    if (!account) throw new Error("Google account not found");
    if (account.encRefreshToken) {
      try {
        const refreshToken = await decryptSecret(account.encRefreshToken, tokenKey());
        await fetch("https://oauth2.googleapis.com/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: refreshToken }).toString(),
        });
      } catch {
        // Revocation is best effort; the grant is useless to us once deleted.
      }
    }
    await ctx.runMutation(internal.googleAccounts.deleteAccount, {
      owner,
      accountId: args.accountId,
    });
  },
});

// ---------------------------------------------------------------------------
// Access tokens for import actions
// ---------------------------------------------------------------------------

/** Mints an access token for an account from a source other than its stored
 *  refresh token. Throws `GoogleReconnectRequiredError` when it cannot. */
export type GoogleAccessTokenSource = (account: Doc<"googleAccounts">) => Promise<string>;

let deviceTokenSource: GoogleAccessTokenSource | null = null;

/** Local mode only. The phone runs these functions itself and gets tokens
 *  from its own Google sign-in, so it stores no refresh token. The server
 *  never calls this. */
export function setGoogleAccessTokenSource(source: GoogleAccessTokenSource | null) {
  deviceTokenSource = source;
}

/** Mints a short-lived access token for a linked account. Access tokens are
 *  never stored or returned to clients. */
export async function getGoogleAccessToken(
  ctx: ActionCtx,
  owner: string,
  accountId: Id<"googleAccounts">
): Promise<{ accessToken: string; account: Doc<"googleAccounts"> }> {
  const account = await ctx.runQuery(internal.googleAccounts.getOwnedAccount, {
    owner,
    accountId,
  });
  if (!account) throw new Error("Google account not found");
  if (deviceTokenSource && account.status !== "needs_reconnect") {
    return { accessToken: await deviceTokenSource(account), account };
  }
  if (account.status === "needs_reconnect" || !account.encRefreshToken) {
    throw new GoogleReconnectRequiredError(accountId);
  }
  const client = requireGoogleClient();
  const refreshToken = await decryptSecret(account.encRefreshToken, tokenKey());
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });
  if (!response.ok) {
    const body = await response.text();
    if (response.status === 400 && body.includes("invalid_grant")) {
      await ctx.runMutation(internal.googleAccounts.markNeedsReconnect, {
        owner,
        accountId,
        error: "Google access expired or was revoked",
      });
      throw new GoogleReconnectRequiredError(accountId);
    }
    throw new Error(`Google token refresh failed (${response.status})`);
  }
  const payload = (await response.json()) as { access_token?: string };
  if (!payload.access_token) throw new Error("Google token refresh returned no access token");
  return { accessToken: payload.access_token, account };
}

// ---------------------------------------------------------------------------
// OAuth callback (registered in http.ts)
// ---------------------------------------------------------------------------

function resultPage(input: { ok: boolean; message: string; returnUrl: string }): Response {
  const title = input.ok ? "Account linked" : "Linking failed";
  const returnUrl = escapeHtml(input.returnUrl);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Pravah</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f8;--fg:#1d1b22;--muted:#6b6676;--accent:#6d4ae0}
@media (prefers-color-scheme:dark){:root{--bg:#121016;--fg:#f1eff5;--muted:#a19bab;--accent:#9b82f5}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{max-width:360px;padding:24px 16px;text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:var(--muted);margin:0 0 24px}
a{display:inline-block;padding:12px 20px;border-radius:14px;background:var(--accent);color:#fff;text-decoration:none;font-weight:600}
</style></head>
<body><main><h1>${title}</h1><p>${escapeHtml(input.message)}</p>
<a href="${returnUrl}">Return to Pravah</a></main>
<script>setTimeout(function(){location.href=${JSON.stringify(input.returnUrl)};},400);</script>
</body></html>`;
  return new Response(html, {
    status: input.ok ? 200 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // The authorization code is in this page's URL; never leak it.
      "Referrer-Policy": "no-referrer",
    },
  });
}

function returnUrlFor(returnTo: "mobile" | "web", status: "ok" | "error"): string {
  if (returnTo === "web") {
    return `${getPrimarySiteUrl().replace(/\/$/, "")}/?googleLink=${status}`;
  }
  const scheme = readEnv().MOBILE_APP_SCHEME ?? "pravah://";
  return `${scheme}sync/linked?status=${status}`;
}

export async function handleGoogleLinkCallback(ctx: ActionCtx, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const googleError = url.searchParams.get("error");

  const session = state
    ? await ctx.runMutation(internal.googleAccounts.consumeLinkSession, {
        stateHash: await sha256Hex(state),
      })
    : null;
  if (!session) {
    return resultPage({
      ok: false,
      message: describeGoogleLinkError("expired_state"),
      returnUrl: returnUrlFor("mobile", "error"),
    });
  }
  const fail = (codeName: string | null) =>
    resultPage({
      ok: false,
      message: describeGoogleLinkError(codeName),
      returnUrl: returnUrlFor(session.returnTo, "error"),
    });
  if (googleError || !code) return fail(googleError);

  try {
    const client = requireGoogleClient();
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: client.redirectUri,
        grant_type: "authorization_code",
        code_verifier: session.codeVerifier,
      }).toString(),
    });
    if (!response.ok) return fail(null);
    const tokens = (await response.json()) as {
      refresh_token?: string;
      id_token?: string;
      scope?: string;
    };
    if (!tokens.id_token) return fail(null);
    const claims = decodeIdTokenClaims(tokens.id_token);
    const grantedScopes = (tokens.scope ?? "").split(" ").filter(Boolean);
    const result = await ctx.runMutation(internal.googleAccounts.upsertLinkedAccount, {
      owner: session.ownerTokenIdentifier,
      googleSub: claims.sub,
      email: claims.email,
      encRefreshToken: tokens.refresh_token
        ? await encryptSecret(tokens.refresh_token, tokenKey())
        : undefined,
      grantedScopes,
    });
    if (!result.ok) return fail("missing_refresh_token");
    return resultPage({
      ok: true,
      message: `Linked ${claims.email}. You can import from it in Pravah now.`,
      returnUrl: returnUrlFor(session.returnTo, "ok"),
    });
  } catch {
    return fail(null);
  }
}

// ---------------------------------------------------------------------------
// Internal functions
// ---------------------------------------------------------------------------

export const getOwnedAccount = internalQuery({
  args: { owner: v.string(), accountId: v.id("googleAccounts") },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.accountId);
    return account && account.ownerTokenIdentifier === args.owner ? account : null;
  },
});

export const listOwnedAccounts = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args) =>
    ctx.db
      .query("googleAccounts")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", args.owner))
      .collect(),
});

export const storeLinkSession = internalMutation({
  args: {
    owner: v.string(),
    stateHash: v.string(),
    codeVerifier: v.string(),
    requestedScopes: v.array(v.string()),
    returnTo: v.union(v.literal("mobile"), v.literal("web")),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    // Sweep this owner's stale sessions here instead of on a cron.
    const sessions = await ctx.db
      .query("googleLinkSessions")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", args.owner))
      .collect();
    for (const session of sessions) {
      if (session.expiresAt < now || session.usedAt !== undefined) {
        await ctx.db.delete(session._id);
      }
    }
    await ctx.db.insert("googleLinkSessions", {
      ownerTokenIdentifier: args.owner,
      stateHash: args.stateHash,
      codeVerifier: args.codeVerifier,
      requestedScopes: args.requestedScopes,
      returnTo: args.returnTo,
      expiresAt: now + LINK_SESSION_TTL_MS,
    });
  },
});

/** Marks a link session used and returns it, or null if it is unknown,
 *  expired, or already used. Single use defeats replayed callbacks. */
export const consumeLinkSession = internalMutation({
  args: { stateHash: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("googleLinkSessions")
      .withIndex("by_state_hash", (q) => q.eq("stateHash", args.stateHash))
      .first();
    const now = Date.now();
    if (!session || session.usedAt !== undefined || session.expiresAt < now) return null;
    await ctx.db.patch(session._id, { usedAt: now });
    return {
      ownerTokenIdentifier: session.ownerTokenIdentifier,
      codeVerifier: session.codeVerifier,
      returnTo: session.returnTo,
    };
  },
});

export const upsertLinkedAccount = internalMutation({
  args: {
    owner: v.string(),
    googleSub: v.string(),
    email: v.string(),
    encRefreshToken: v.optional(v.string()),
    grantedScopes: v.array(v.string()),
  },
  handler: async (ctx, args): Promise<{ ok: boolean; accountId?: Id<"googleAccounts"> }> => {
    const now = Date.now();
    const existing = await ctx.db
      .query("googleAccounts")
      .withIndex("by_owner_sub", (q) =>
        q.eq("ownerTokenIdentifier", args.owner).eq("googleSub", args.googleSub)
      )
      .first();
    const encRefreshToken = args.encRefreshToken ?? existing?.encRefreshToken;
    if (!encRefreshToken) return { ok: false };
    if (existing) {
      await ctx.db.patch(existing._id, {
        email: args.email,
        encRefreshToken,
        grantedScopes: args.grantedScopes,
        status: "active",
        lastError: undefined,
        updatedAt: now,
      });
      return { ok: true, accountId: existing._id };
    }
    const accountId = await ctx.db.insert("googleAccounts", {
      ownerTokenIdentifier: args.owner,
      googleSub: args.googleSub,
      email: args.email,
      encRefreshToken,
      grantedScopes: args.grantedScopes,
      status: "active",
      calendarIds: ["primary"],
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, accountId };
  },
});

export const markNeedsReconnect = internalMutation({
  args: { owner: v.string(), accountId: v.id("googleAccounts"), error: v.string() },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.accountId);
    if (!account || account.ownerTokenIdentifier !== args.owner) return;
    await ctx.db.patch(account._id, {
      status: "needs_reconnect",
      encRefreshToken: undefined,
      lastError: args.error,
      updatedAt: Date.now(),
    });
  },
});

export const deleteAccount = internalMutation({
  args: { owner: v.string(), accountId: v.id("googleAccounts") },
  handler: async (ctx, args) => {
    const account = await ctx.db.get(args.accountId);
    if (!account || account.ownerTokenIdentifier !== args.owner) return;
    await ctx.db.delete(account._id);
  },
});
