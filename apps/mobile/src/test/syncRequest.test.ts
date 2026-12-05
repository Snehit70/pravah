import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = new Map<string, string>();

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storage.delete(key);
    }),
  },
}));

import {
  cancelSyncRequest,
  checkDelay,
  checkSyncRequest,
  loadSyncRequest,
  reopenSyncRequest,
  requestSync,
  resetSyncRequestForTests,
  SYNC_REQUEST_KEY,
  type SyncRequestCloud,
  type SyncRequestDeps,
} from "../lib/syncRequest";

type Answer = Awaited<ReturnType<SyncRequestCloud["accessState"]>>;

/** A fake account and server. `answer` is what the server says next. */
function fakeDeps(options: { email?: string | null; answer?: Answer } = {}) {
  const fake = {
    now: 1_000_000,
    email: options.email === undefined ? "me@example.com" : options.email,
    answer: options.answer ?? ({ state: "pending", requestedAt: 900_000 } as Answer),
    online: true,
    failNext: false,
    signedIn: false,
    /** The account the Pravah session belongs to. */
    sessionEmail: null as string | null,
    /** Drops the connection right after the next sign-in. */
    offlineAfterSignIn: false,
    signOuts: 0,
    signInAccounts: [] as (string | undefined)[],
    calls: 0,
    beforeAnswer: null as null | (() => Promise<void>),
  };
  const deps: SyncRequestDeps = {
    async signIn(account) {
      fake.signInAccounts.push(account);
      if (!fake.email) return null;
      fake.signedIn = true;
      fake.sessionEmail = fake.email;
      if (fake.offlineAfterSignIn) fake.online = false;
      return fake.email;
    },
    async cloud() {
      if (!fake.online) return null;
      if (!fake.signedIn) return "signedOut";
      const reply = async () => {
        fake.calls += 1;
        await fake.beforeAnswer?.();
        if (fake.failNext) {
          fake.failNext = false;
          throw new Error("server error");
        }
        return fake.answer;
      };
      return { email: fake.sessionEmail ?? "", requestAccess: reply, accessState: reply };
    },
    async signOut() {
      fake.signedIn = false;
      fake.signOuts += 1;
    },
    now: () => fake.now,
  };
  return { fake, deps };
}

beforeEach(() => {
  storage.clear();
  resetSyncRequestForTests();
});

describe("sync request", () => {
  it("does nothing when the user backs out of Google sign-in", async () => {
    const { fake, deps } = fakeDeps({ email: null });
    expect(await requestSync(deps)).toBeNull();
    expect(fake.calls).toBe(0);
    expect(await loadSyncRequest()).toEqual({ status: "none" });
  });

  it("records a pending request and keeps it across launches", async () => {
    const { deps } = fakeDeps();
    const request = await requestSync(deps);
    expect(request).toEqual({
      status: "pending",
      email: "me@example.com",
      requestedAt: 900_000,
      nextCheckAt: 1_000_000 + checkDelay(0),
      checks: 0,
    });

    resetSyncRequestForTests();
    expect(await loadSyncRequest()).toEqual(request);
  });

  it("asks with the Google account linked on this phone", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps, { account: "me@example.com" });
    await requestSync(deps);
    expect(fake.signInAccounts).toEqual(["me@example.com", undefined]);
  });

  it("signs out and saves nothing when the request fails", async () => {
    const { fake, deps } = fakeDeps();
    fake.failNext = true;
    await expect(requestSync(deps)).rejects.toThrow("server error");
    expect(fake.signedIn).toBe(false);
    expect(storage.has(SYNC_REQUEST_KEY)).toBe(false);
  });

  it("asks the server only when the backoff allows, unless forced", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    const calls = fake.calls;

    fake.now += checkDelay(0) - 1;
    await checkSyncRequest(deps);
    expect(fake.calls).toBe(calls);

    await checkSyncRequest(deps, { force: true });
    expect(fake.calls).toBe(calls + 1);

    // Each answer that stays pending doubles the wait.
    const after = await loadSyncRequest();
    expect(after).toMatchObject({ status: "pending", checks: 1, nextCheckAt: fake.now + checkDelay(1) });
    expect(checkDelay(1)).toBe(2 * checkDelay(0));
    expect(checkDelay(100)).toBe(6 * 60 * 60_000);
  });

  it("turns approved when the server says so", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.answer = { state: "approved", requestedAt: 900_000 };
    fake.now += checkDelay(0);
    expect(await checkSyncRequest(deps)).toMatchObject({ status: "approved", email: "me@example.com" });
    // An approved request is not checked again.
    const calls = fake.calls;
    await checkSyncRequest(deps, { force: true });
    expect(fake.calls).toBe(calls);
  });

  it("counts a failed or offline check and keeps the request", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.failNext = true;
    expect(await checkSyncRequest(deps, { force: true })).toMatchObject({ status: "pending", checks: 1 });
    fake.online = false;
    expect(await checkSyncRequest(deps, { force: true })).toMatchObject({ status: "pending", checks: 2 });
  });

  it("marks the request signed out when an automatic check finds no session", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.signedIn = false; // the session expired
    fake.now += checkDelay(0);
    expect(await checkSyncRequest(deps)).toMatchObject({ status: "pending", checks: 1, signedOut: true });
    // No sign-in without the user asking.
    expect(fake.signInAccounts).toHaveLength(1);

    // Offline says nothing about the session.
    fake.online = false;
    fake.now += checkDelay(1);
    expect(await checkSyncRequest(deps)).toMatchObject({ status: "pending", checks: 2, signedOut: true });
  });

  it("signs in again with the account that asked when the user checks", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.signedIn = false;
    fake.answer = { state: "approved", requestedAt: 900_000 };
    const result = await checkSyncRequest(deps, { force: true });
    expect(result).toMatchObject({ status: "approved", email: "me@example.com" });
    expect(result).not.toHaveProperty("signedOut");
    expect(fake.signInAccounts).toEqual([undefined, "me@example.com"]);
  });

  it("refuses a different account when signing in again", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.signedIn = false;
    fake.email = "other@example.com";
    const calls = fake.calls;
    await expect(checkSyncRequest(deps, { force: true })).rejects.toThrow("Sign in with me@example.com");
    expect(fake.signedIn).toBe(false);
    expect(fake.calls).toBe(calls);
    expect(await loadSyncRequest()).toMatchObject({ status: "pending", email: "me@example.com" });
  });

  it("stays signed out when the user backs out of signing in again", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.signedIn = false;
    fake.email = null;
    expect(await checkSyncRequest(deps, { force: true })).toMatchObject({ status: "pending", checks: 0, signedOut: true });
  });

  it("ignores and ends a session that belongs to another account", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.sessionEmail = "other@example.com";
    fake.answer = { state: "approved", requestedAt: 900_000 };
    const calls = fake.calls;
    fake.now += checkDelay(0);
    expect(await checkSyncRequest(deps)).toMatchObject({ status: "pending", signedOut: true });
    expect(fake.calls).toBe(calls);
    expect(fake.signedIn).toBe(false);
  });

  it("clears signed out after signing in again, even when the check then fails", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.signedIn = false;
    fake.now += checkDelay(0);
    expect(await checkSyncRequest(deps)).toMatchObject({ signedOut: true });

    fake.offlineAfterSignIn = true;
    expect(await checkSyncRequest(deps, { force: true })).toMatchObject({ status: "pending", checks: 2 });
    resetSyncRequestForTests();
    expect(await loadSyncRequest()).not.toHaveProperty("signedOut");
  });

  it("runs one check at a time", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    const calls = fake.calls;
    fake.now += checkDelay(0);
    // The second check waits for the first, whose answer moves the backoff.
    const [first, second] = await Promise.all([checkSyncRequest(deps), checkSyncRequest(deps)]);
    expect(fake.calls).toBe(calls + 1);
    expect(second).toEqual(first);
  });

  it("reopens an approved request when the server takes approval back", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.answer = { state: "approved", requestedAt: 900_000 };
    await checkSyncRequest(deps, { force: true });
    await reopenSyncRequest(fake.now);
    expect(await loadSyncRequest()).toMatchObject({ status: "pending", nextCheckAt: fake.now, checks: 0 });

    fake.answer = { state: "pending", requestedAt: 900_000 };
    expect(await checkSyncRequest(deps)).toMatchObject({ status: "pending", checks: 1 });
  });

  it("forgets the request and signs out when the server has none", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.answer = { state: "none" };
    expect(await checkSyncRequest(deps, { force: true })).toEqual({ status: "none" });
    expect(fake.signedIn).toBe(false);
    expect(storage.has(SYNC_REQUEST_KEY)).toBe(false);
  });

  it("cancels: signs out and forgets the request", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    await cancelSyncRequest(deps);
    expect(fake.signOuts).toBe(1);
    expect(await loadSyncRequest()).toEqual({ status: "none" });
    expect(storage.has(SYNC_REQUEST_KEY)).toBe(false);
  });

  it("keeps a cancel made while a check was in flight", async () => {
    const { fake, deps } = fakeDeps();
    await requestSync(deps);
    fake.answer = { state: "approved", requestedAt: 900_000 };
    fake.beforeAnswer = () => cancelSyncRequest(deps);
    expect(await checkSyncRequest(deps, { force: true })).toEqual({ status: "none" });
    expect(storage.has(SYNC_REQUEST_KEY)).toBe(false);
  });

  it("reads a damaged stored value as no request", async () => {
    storage.set(SYNC_REQUEST_KEY, "{not json");
    expect(await loadSyncRequest()).toEqual({ status: "none" });
  });
});
