import { GoogleSignin, type User } from "@react-native-google-signin/google-signin";
import type { Doc } from "../../../../../convex/_generated/dataModel";
import { GoogleReconnectRequiredError } from "../../../../../convex/googleAccounts";
import { capabilitiesFromScopes, GOOGLE_SCOPES, type GoogleCapability } from "../../../../../convex/googleTokens";
import type { DeviceGoogleAccount, LocalGoogleDevice } from "./localGoogleOverrides";

/**
 * Google for a local workspace, through the phone's own Google sign-in.
 *
 * There is no Pravah account and no server: the phone asks Google for
 * Calendar or Gmail access, and the Google SDK keeps the grant and mints
 * access tokens. Pravah stores none of them.
 */

async function currentUser(): Promise<User | null> {
  const signedIn = GoogleSignin.getCurrentUser();
  if (signedIn) return signedIn;
  const silent = await GoogleSignin.signInSilently();
  return silent.type === "success" ? silent.data : null;
}

/**
 * Asks Google for `capabilities` on this phone. Shows the account picker for
 * a new link; a reconnect reuses the linked account (`reuseEmail`) when the
 * phone is still signed in to it. Returns null when the user backs out.
 * `localGoogle:linkAccount` checks the account itself.
 */
export async function connectGoogleOnDevice(input: {
  capabilities: GoogleCapability[];
  reuseEmail?: string;
}): Promise<DeviceGoogleAccount | null> {
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  let user = input.reuseEmail ? await currentUser().catch(() => null) : null;
  if (!user || user.user.email.toLowerCase() !== input.reuseEmail?.toLowerCase()) {
    // Signing out first makes Google show the picker instead of reusing
    // whichever account the phone signed in to last.
    await GoogleSignin.signOut().catch(() => null);
    const result = await GoogleSignin.signIn();
    if (result.type !== "success") return null;
    user = result.data;
  }
  // Sign-in already granted the identity scopes.
  const signedIn = user;
  const missing = input.capabilities
    .map((capability) => GOOGLE_SCOPES[capability])
    .filter((scope) => !signedIn.scopes.includes(scope));
  if (missing.length > 0) {
    const granted = await GoogleSignin.addScopes({ scopes: missing });
    if (!granted || granted.type !== "success") return null;
    user = granted.data;
  }
  return { googleSub: user.user.id, email: user.user.email, grantedScopes: user.scopes };
}

export const deviceGoogle: LocalGoogleDevice = {
  async accessToken(account: Doc<"googleAccounts">) {
    const user = await currentUser().catch(() => null);
    if (!user || user.user.id !== account.googleSub) throw new GoogleReconnectRequiredError(account._id);
    // A fresh sign-in on this phone (sync request, sign-in screen) can come
    // back without Gmail or Calendar. A reconnect asks for them again.
    const missing = capabilitiesFromScopes(account.grantedScopes).some(
      (capability) => !user.scopes.includes(GOOGLE_SCOPES[capability]),
    );
    if (missing) throw new GoogleReconnectRequiredError(account._id);
    return (await GoogleSignin.getTokens()).accessToken;
  },
  async forget() {
    await GoogleSignin.revokeAccess();
  },
};
