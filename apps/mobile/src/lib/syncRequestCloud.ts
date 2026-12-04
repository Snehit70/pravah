import { GoogleSignin, type User } from "@react-native-google-signin/google-signin";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../../../convex/_generated/api";
import { authClient, authStorageReady } from "./auth-client";
import type { SyncRequestDeps } from "./syncRequest";

export type CloudSession =
  | { kind: "ready"; client: ConvexHttpClient; email: string }
  /** No session: it ended or expired. Signing in again fixes it. */
  | { kind: "signedOut" }
  /** Offline, or Pravah did not answer. Says nothing about the session. */
  | { kind: "unreachable" };

/**
 * Cloud calls from a local workspace. Local mode mounts no Convex provider,
 * so these use a one-off HTTP client with the signed-in account's token.
 */
export async function cloudSession(): Promise<CloudSession> {
  const convexUrl = process.env.EXPO_PUBLIC_CONVEX_URL;
  if (!convexUrl) return { kind: "unreachable" };
  await authStorageReady;
  // A network failure throws.
  const result = await authClient.convex.token({ fetchOptions: { throw: false } }).catch(() => null);
  if (!result) return { kind: "unreachable" };
  const token = result.data?.token;
  if (!token) return noSession(result.error);
  // Whose session it is: the caller checks it against the request.
  const current = await authClient.getSession({ fetchOptions: { throw: false } }).catch(() => null);
  if (!current) return { kind: "unreachable" };
  const email = current.data?.user?.email;
  if (!email) return noSession(current.error);
  const client = new ConvexHttpClient(convexUrl);
  client.setAuth(token);
  return { kind: "ready", client, email };
}

/** Auth routes answer 401 without a session. Any other failure (no
 *  response, a server error) leaves the session unknown. */
function noSession(error: { status: number } | null | undefined): CloudSession {
  if (!error) return { kind: "signedOut" };
  return error.status === 401 || error.status === 403 ? { kind: "signedOut" } : { kind: "unreachable" };
}

/** The phone's Google sign-in when it is `email`, with a fresh ID token.
 *  Reusing it keeps local Gmail and Calendar connected: no sign-out, no
 *  picker the user could back out of. */
async function linkedUser(email: string): Promise<User | null> {
  const silent = await GoogleSignin.signInSilently().catch(() => null);
  if (silent?.type !== "success") return null;
  return silent.data.user.email.toLowerCase() === email.toLowerCase() ? silent.data : null;
}

/** The account picker. Signing out of the SDK first makes Google show it
 *  instead of reusing the last account; the sign-out keeps its grants. */
async function pickUser(): Promise<User | null> {
  await GoogleSignin.signOut().catch(() => null);
  const result = await GoogleSignin.signIn();
  return result.type === "success" ? result.data : null;
}

export const syncRequestDeps: SyncRequestDeps = {
  async signIn(account) {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const user = (account ? await linkedUser(account) : null) ?? (await pickUser());
    if (!user) return null;
    const idToken = user.idToken;
    if (!idToken) throw new Error("Google sign-in did not return an ID token.");
    await authStorageReady;
    const { error } = await authClient.signIn.social({
      provider: "google",
      idToken: { token: idToken },
      callbackURL: "/",
    });
    if (error) {
      throw new Error(`Sign-in rejected: ${error.message || error.statusText || `HTTP ${error.status}`}`);
    }
    return user.user.email;
  },
  async cloud() {
    const session = await cloudSession();
    if (session.kind !== "ready") return session.kind === "signedOut" ? "signedOut" : null;
    const { client, email } = session;
    return {
      email,
      requestAccess: () => client.mutation(api.users.requestCloudAccess, {}),
      accessState: () => client.query(api.users.getAccessState, {}),
    };
  },
  async signOut() {
    await authStorageReady;
    await authClient.signOut();
  },
  now: () => Date.now(),
};
