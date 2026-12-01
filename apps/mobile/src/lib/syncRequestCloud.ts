import { GoogleSignin } from "@react-native-google-signin/google-signin";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../../../convex/_generated/api";
import { authClient, authStorageReady } from "./auth-client";
import type { SyncRequestDeps } from "./syncRequest";

/**
 * Cloud calls from a local workspace. Local mode mounts no Convex provider,
 * so these use a one-off HTTP client with the signed-in account's token.
 */
export async function authedCloudClient(): Promise<ConvexHttpClient | null> {
  const convexUrl = process.env.EXPO_PUBLIC_CONVEX_URL;
  if (!convexUrl) return null;
  await authStorageReady;
  const { data } = await authClient.convex.token({ fetchOptions: { throw: false } });
  const token = data?.token;
  if (!token) return null;
  const client = new ConvexHttpClient(convexUrl);
  client.setAuth(token);
  return client;
}

export const syncRequestDeps: SyncRequestDeps = {
  async signIn() {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    // Show the account picker instead of reusing whichever account linked
    // Gmail on this phone. Signing out of the SDK keeps its grants.
    await GoogleSignin.signOut().catch(() => null);
    const result = await GoogleSignin.signIn();
    if (result.type !== "success") return null;
    const idToken = result.data.idToken;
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
    return result.data.user.email;
  },
  async cloud() {
    const client = await authedCloudClient();
    if (!client) return null;
    return {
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
