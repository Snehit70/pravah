import { makeFunctionReference } from "convex/server";
import { internal } from "../../../../../convex/_generated/api";
import type { Doc } from "../../../../../convex/_generated/dataModel";
import { CloudOnlyError, type LocalFunctionCtx, type LocalOverride } from "./localRuntime";

/**
 * Google accounts in local mode.
 *
 * Gmail scan, Calendar preview and import, the review queue and undo run the
 * server's own functions on the device. Only the account link changes. The
 * phone signs in to Google itself (`deviceGoogle.ts`), so no refresh token
 * exists anywhere: each call asks the phone for a fresh access token.
 *
 * One Google account per local workspace. The phone holds one Google sign-in
 * at a time, so a second account would sign the first one out. More accounts
 * need sync.
 */

/** What the phone's Google sign-in reports after the user grants access. */
export type DeviceGoogleAccount = { googleSub: string; email: string; grantedScopes: string[] };

/** The phone's Google sign-in, as the local runtime uses it. */
export type LocalGoogleDevice = {
  /** A short-lived access token for this account. Throws
   *  `GoogleReconnectRequiredError` when the phone is signed in to another
   *  account or to none. */
  accessToken(account: Doc<"googleAccounts">): Promise<string>;
  /** Revokes the phone's Google grant after the account is unlinked. */
  forget(): Promise<void>;
};

export const ONE_GOOGLE_ACCOUNT = "one_google_account";

/** Device-only: records the account the phone just signed in to. */
export const linkDeviceGoogleAccountRef = makeFunctionReference<
  "mutation",
  DeviceGoogleAccount,
  { accountId: string }
>("localGoogle:linkAccount");

async function owner(ctx: LocalFunctionCtx) {
  return (await ctx.auth.getUserIdentity()).tokenIdentifier;
}

const linkAccount: LocalOverride = {
  kind: "mutation",
  handler: async (ctx, args) => {
    if (!ctx.db) throw new Error("linkAccount runs as a mutation");
    const ownerTokenIdentifier = await owner(ctx);
    const googleSub = String(args.googleSub);
    const email = String(args.email);
    const grantedScopes = (args.grantedScopes as string[]).map(String);
    const now = Date.now();
    const accounts = (await ctx.db
      .query("googleAccounts")
      .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", ownerTokenIdentifier))
      .collect()) as unknown as Array<Doc<"googleAccounts">>;
    const existing = accounts.find((account) => account.googleSub === googleSub);
    if (!existing && accounts.length > 0) throw new Error(ONE_GOOGLE_ACCOUNT);
    if (existing) {
      await ctx.db.patch(existing._id, {
        email,
        grantedScopes,
        status: "active",
        lastError: undefined,
        updatedAt: now,
      });
      return { accountId: existing._id };
    }
    const accountId = await ctx.db.insert("googleAccounts", {
      ownerTokenIdentifier,
      googleSub,
      email,
      grantedScopes,
      status: "active",
      calendarIds: ["primary"],
      createdAt: now,
      updatedAt: now,
    });
    return { accountId };
  },
};

export function localGoogleOverrides(device: LocalGoogleDevice): Record<string, LocalOverride> {
  return {
    "localGoogle:linkAccount": linkAccount,
    // The browser consent flow needs the server's OAuth client and callback.
    "googleAccounts:createLinkUrl": {
      kind: "action",
      handler: () => {
        throw new CloudOnlyError("googleAccounts:createLinkUrl");
      },
    },
    "googleAccounts:unlink": {
      kind: "action",
      handler: async (ctx, args) => {
        if (!ctx.runMutation) throw new Error("unlink runs as an action");
        await ctx.runMutation(internal.googleAccounts.deleteAccount, {
          owner: await owner(ctx),
          accountId: args.accountId,
        });
        try {
          await device.forget();
        } catch {
          // Best effort, as on the server: the account is gone either way.
        }
        return null;
      },
    },
  };
}
