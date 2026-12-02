import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import type { CloudAccessState } from "../../../../convex/users";

/**
 * A local workspace's request to sync to the cloud.
 *
 * The user signs in with Google only to ask. Until the request is approved
 * (a manual flip on the server), the app stays fully local: the cloud tree
 * never mounts, so nothing runs `users.store` or subscribes to cloud data.
 * The app asks the server only when it comes to the foreground, and backs
 * off while the answer stays "pending".
 *
 * The `pravah_` prefix keeps the request inside the Danger Zone wipe.
 */
export type SyncRequest =
  | { status: "none" }
  | {
      status: "pending" | "approved";
      email: string;
      requestedAt: number | null;
      /** No server check before this time, unless the user asks. */
      nextCheckAt: number;
      /** Checks that came back still pending; sets the backoff. */
      checks: number;
    };

export const SYNC_REQUEST_KEY = "pravah_sync_request_v1";

const FIRST_CHECK_MS = 60_000;
const MAX_CHECK_MS = 6 * 60 * 60_000;

/** Wait after `checks` unanswered checks: 1 min, 2, 4, … up to 6 hours. */
export function checkDelay(checks: number): number {
  return Math.min(MAX_CHECK_MS, FIRST_CHECK_MS * 2 ** Math.min(checks, 16));
}

type AccessAnswer = { state: CloudAccessState; requestedAt?: number };

/** The server, reached with the signed-in account's token. */
export type SyncRequestCloud = {
  requestAccess(): Promise<AccessAnswer>;
  accessState(): Promise<AccessAnswer>;
};

export type SyncRequestDeps = {
  /** Signs in to Pravah with Google. Uses `account` without asking when the
   *  phone is signed in to it, so local Gmail and Calendar stay connected;
   *  otherwise shows the account picker. Returns the account's email, or
   *  null when the user backs out. Throws when sign-in fails. */
  signIn(account?: string): Promise<string | null>;
  /** The server for the signed-in account; null when no token is available
   *  (offline, or the session ended). */
  cloud(): Promise<SyncRequestCloud | null>;
  /** Ends the Pravah session. Leaves the phone's Google sign-in alone, so
   *  local Gmail and Calendar keep working. */
  signOut(): Promise<void>;
  now(): number;
};

type State = { loaded: false } | { loaded: true; request: SyncRequest };

let state: State = { loaded: false };
let loading: Promise<SyncRequest> | null = null;
const listeners = new Set<() => void>();

function emit(next: State) {
  state = next;
  for (const listener of [...listeners]) listener();
}

function parse(value: string | null): SyncRequest {
  if (!value) return { status: "none" };
  try {
    const parsed = JSON.parse(value) as Partial<Extract<SyncRequest, { email: string }>>;
    if ((parsed.status === "pending" || parsed.status === "approved") && typeof parsed.email === "string") {
      return {
        status: parsed.status,
        email: parsed.email,
        requestedAt: typeof parsed.requestedAt === "number" ? parsed.requestedAt : null,
        nextCheckAt: typeof parsed.nextCheckAt === "number" ? parsed.nextCheckAt : 0,
        checks: typeof parsed.checks === "number" ? parsed.checks : 0,
      };
    }
  } catch {
    // A damaged value reads as no request; the server still has it.
  }
  return { status: "none" };
}

/** Reads the stored request once per JS runtime. Never rejects. */
export function loadSyncRequest(): Promise<SyncRequest> {
  if (state.loaded) return Promise.resolve(state.request);
  loading ??= AsyncStorage.getItem(SYNC_REQUEST_KEY)
    .catch(() => null)
    .then((value) => {
      if (!state.loaded) emit({ loaded: true, request: parse(value) });
      return state.loaded ? state.request : { status: "none" as const };
    });
  return loading;
}

async function save(request: SyncRequest) {
  emit({ loaded: true, request });
  if (request.status === "none") await AsyncStorage.removeItem(SYNC_REQUEST_KEY);
  else await AsyncStorage.setItem(SYNC_REQUEST_KEY, JSON.stringify(request));
}

function fromAnswer(email: string, answer: AccessAnswer, now: number, checks: number): SyncRequest {
  if (answer.state === "none") return { status: "none" };
  return {
    status: answer.state,
    email,
    requestedAt: answer.requestedAt ?? null,
    nextCheckAt: now + checkDelay(checks),
    checks,
  };
}

/**
 * Signs in and asks for sync, with `account` (the Google account linked on
 * this phone) when there is one. Returns the new request, or null when the
 * user backed out of Google sign-in. Throws when sign-in or the request
 * fails; a failed request leaves no session behind.
 */
export async function requestSync(
  deps: SyncRequestDeps,
  options: { account?: string } = {},
): Promise<SyncRequest | null> {
  const email = await deps.signIn(options.account);
  if (!email) return null;
  try {
    const cloud = await deps.cloud();
    if (!cloud) throw new Error("Could not reach Pravah. Try again.");
    const request = fromAnswer(email, await cloud.requestAccess(), deps.now(), 0);
    await save(request);
    return request;
  } catch (error) {
    await deps.signOut().catch(() => undefined);
    throw error;
  }
}

/**
 * Asks the server whether a pending request was approved. Skips the call
 * until the backoff allows it, unless `force` (the user tapped "Check now").
 * A failed call counts as an unanswered check.
 */
export async function checkSyncRequest(deps: SyncRequestDeps, options: { force?: boolean } = {}): Promise<SyncRequest> {
  const current = await loadSyncRequest();
  if (current.status !== "pending") return current;
  const now = deps.now();
  if (!options.force && now < current.nextCheckAt) return current;
  const checks = current.checks + 1;
  let answer: AccessAnswer | null = null;
  try {
    answer = await (await deps.cloud())?.accessState() ?? null;
  } catch {
    answer = null;
  }
  // The user may have cancelled while the call was in flight.
  const latest = state.loaded ? state.request : current;
  if (latest.status !== "pending") return latest;
  const next = answer
    ? fromAnswer(current.email, answer, now, checks)
    : { ...current, nextCheckAt: now + checkDelay(checks), checks };
  if (next.status === "none") await deps.signOut().catch(() => undefined);
  await save(next);
  return next;
}

/** Withdraws locally: ends the session and forgets the request. The server
 *  keeps the request time, so asking again later is not a new request. */
export async function cancelSyncRequest(deps: Pick<SyncRequestDeps, "signOut">): Promise<void> {
  const current = await loadSyncRequest();
  if (current.status === "none") return;
  await save({ status: "none" });
  await deps.signOut().catch(() => undefined);
}

/** The upload finished and the app is moving to the cloud: the request is
 *  done. Keeps the session, which the cloud workspace signs in with. */
export async function completeSyncRequest(): Promise<void> {
  await save({ status: "none" });
}

/** Forgets the in-memory request after the Danger Zone wipe removed it. */
export function resetSyncRequest() {
  emit({ loaded: true, request: { status: "none" } });
}

/** Test seam: forget everything loaded in this runtime. */
export function resetSyncRequestForTests() {
  state = { loaded: false };
  loading = null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot() {
  return state;
}

/** `undefined` until the stored request has been read. */
export function useSyncRequest(): SyncRequest | undefined {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  return current.loaded ? current.request : undefined;
}
