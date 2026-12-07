import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Subscription { name: string; args: unknown; onValue: (v: unknown) => void; onError: (e: Error) => void; }

const { FakeConvexClient } = vi.hoisted(() => {
  class FakeConvexClient {
    static instances: FakeConvexClient[] = [];
    readonly url: string;
    authFetcher: ((args?: { forceRefreshToken: boolean }) => Promise<string | null>) | null = null;
    subscriptions: Subscription[] = [];
    closed = false;
    onUpdateCalls = 0;

    constructor(url: string) { this.url = url; FakeConvexClient.instances.push(this); }
    setAuth(f: (args?: { forceRefreshToken: boolean }) => Promise<string | null>) { this.authFetcher = f; }
    onUpdate(ref: unknown, args: unknown, onValue: (v: unknown) => void, onError: (e: Error) => void) {
      this.onUpdateCalls += 1;
      const entry: Subscription = { name: (ref as Record<symbol, string>)[Symbol.for("functionName")], args, onValue, onError };
      this.subscriptions.push(entry);
      return () => { this.subscriptions = this.subscriptions.filter((s) => s !== entry); };
    }
    async close() { this.closed = true; }
    named(name: string) { return this.subscriptions.filter((s) => s.name === name); }
  }
  return { FakeConvexClient };
});

vi.mock("convex/browser", () => ({ ConvexClient: FakeConvexClient }));

import { runWatch, WatchAuthError, WATCH_HEARTBEAT_MS } from "../../packages/cli/src/watchClient";
import type { WatchSnapshot } from "../../packages/cli/src/watchSnapshot";

const SITE_URL = "https://x.eu-west-1.convex.site";
const CONVEX_URL = "https://x.eu-west-1.convex.cloud";
const LATE = new Date(2026, 8, 28, 23, 59, 30).getTime();
const BOARD = [{ id: "t1", title: "Ship", status: "timeline", deadline: "2026-09-28" }];
const DONE = [{ id: "t2", title: "Done", status: "completed" }];
const GOALS = [{ id: "g1", text: "Ship v2" }];
const LINKS = { t2: "g1" };

let tokenCalls: Array<{ token: string; expiresAt: number }> = [];
let fetchMock: ReturnType<typeof vi.fn>;

function respondWithToken(token: string, expiresAt: number, watchReadModel?: number, watchSourceParts?: number) {
  tokenCalls.push({ token, expiresAt });
  fetchMock.mockResolvedValueOnce({
    ok: true, status: 200,
    json: async () => ({ token, expiresAt, watchReadModel, watchSourceParts, convexUrl: CONVEX_URL, siteUrl: SITE_URL, label: "Laptop" }),
  });
}

describe("runWatch", () => {
  let clock: number;
  let snapshots: WatchSnapshot[];
  let logs: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    FakeConvexClient.instances = [];
    tokenCalls = [];
    snapshots = [];
    logs = [];
    clock = new Date(2026, 8, 28, 12, 0, 0).getTime();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const start = async (overrides: Partial<Parameters<typeof runWatch>[0]> = {}, watchReadModel?: number, watchSourceParts?: number) => {
    respondWithToken("token-1", clock + 15 * 60 * 1000, watchReadModel, watchSourceParts);
    return runWatch({
      siteUrl: SITE_URL, bearerToken: "pravah_cred_secret",
      onSnapshot: (s) => snapshots.push(s), log: (m) => logs.push(m), now: () => clock, ...overrides,
    });
  };
  const client = () => FakeConvexClient.instances[0]!;
  const deliverLegacyAll = () => {
    for (const [name, v] of [["tasks:listBoardTasks", BOARD], ["tasks:listTodayCompletedTasks", DONE], ["goals:list", GOALS], ["goals:listLinks", LINKS]] as const) {
      client().named(name)[0]!.onValue(v);
    }
  };

  it("supports negotiated single/partitioned read models, preserves last snapshot across errors & midnight, and closes cleanly", async () => {
    const single = await start({}, 1);
    expect(client().subscriptions.map((s) => s.name).sort()).toEqual(["goals:list", "watchProjection:sources"]);
    const feed = client().named("watchProjection:sources")[0]!;
    feed.onValue({ boardTasks: BOARD, completedToday: DONE, goalLinks: LINKS });
    client().named("goals:list")[0]!.onValue(GOALS);
    expect(snapshots[0]).toMatchObject({ counts: { active: 1 } });
    feed.onError(new Error("temporary"));
    expect(snapshots.at(-1)!.errors).toEqual(["watchProjection:sources"]);
    await single.close();
    expect(client().subscriptions).toHaveLength(0);

    FakeConvexClient.instances = [];
    snapshots = [];
    const parts = await start({}, 1, 1);
    const feeds = client().named("watchProjection:sources");
    const inbox = feeds.find((f) => (f.args as { part?: string }).part === "inbox")!;
    const timeline = feeds.find((f) => (f.args as { part?: string }).part === "timeline")!;
    client().named("goals:list")[0]!.onValue(GOALS);
    timeline.onValue({ boardTasks: BOARD, completedToday: DONE, goalLinks: LINKS });
    await Promise.resolve();
    expect(snapshots).toHaveLength(0);
    inbox.onValue({ boardTasks: [], completedToday: [], goalLinks: {} });
    await Promise.resolve();
    expect(snapshots).toHaveLength(1);
    await parts.close();
  });

  it("bounds day query, waits for all legacy sources, handles errors/recovery, and runs idle heartbeats until closed", async () => {
    const handle = await start();
    expect(client().named("tasks:listTodayCompletedTasks")[0]!.args).toEqual({
      dayStartMs: new Date(2026, 8, 28).getTime(), dayEndMs: new Date(2026, 8, 29).getTime(),
    });
    client().named("goals:list")[0]!.onError(new Error("early"));
    expect(snapshots).toHaveLength(0);
    deliverLegacyAll();
    expect(snapshots).toHaveLength(1);

    clock += 61 * 1000;
    vi.advanceTimersByTime(61 * 1000);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]!.generatedAt).toBeGreaterThan(snapshots[0]!.generatedAt);

    client().named("goals:list")[0]!.onError(new Error("boom"));
    expect(snapshots[2]!.errors).toEqual(["goals:list"]);
    clock += 61 * 1000;
    vi.advanceTimersByTime(61 * 1000);
    expect(snapshots).toHaveLength(3);

    client().named("goals:list")[0]!.onValue(GOALS);
    expect(snapshots.at(-1)!.errors ?? []).toEqual([]);
    await handle.close();
    const afterClose = snapshots.length;
    clock += 10 * 60 * 1000;
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(snapshots).toHaveLength(afterClose);
    expect(client().closed).toBe(true);
  });

  it("refreshes expiring/forced tokens, recovers from timeout, reports revoked credentials, and aborts on close", async () => {
    const authErrors: Error[] = [];
    const handle = await start({ onAuthError: (e) => authErrors.push(e) });
    const fetchToken = client().authFetcher!;
    expect(await fetchToken()).toBe("token-1");

    clock = tokenCalls[0]!.expiresAt - 30 * 1000;
    respondWithToken("token-2", clock + 15 * 60 * 1000);
    expect(await fetchToken()).toBe("token-2");

    respondWithToken("forced", clock + 15 * 60 * 1000);
    expect(await fetchToken({ forceRefreshToken: true })).toBe("forced");

    deliverLegacyAll();
    const lastTs = snapshots.at(-1)!.generatedAt;
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    const pendingRetry = fetchToken({ forceRefreshToken: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots.at(-1)).toMatchObject({ generatedAt: lastTs, errors: ["authentication"] });
    respondWithToken("recovered", clock + 15 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pendingRetry).toBe("recovered");

    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_i, init) => {
      signal = init.signal;
      return new Promise((_r, rej) => signal!.addEventListener("abort", () => rej(signal!.reason), { once: true }));
    });
    const inFlight = fetchToken({ forceRefreshToken: true });
    await vi.advanceTimersByTimeAsync(0);
    await handle.close();
    expect(signal!.aborted).toBe(true);
    expect(await inFlight).toBeNull();

    FakeConvexClient.instances = [];
    await start({ onAuthError: (e) => authErrors.push(e) });
    clock = tokenCalls.at(-1)!.expiresAt - 30 * 1000;
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, text: async () => "nope" });
    await client().authFetcher!();
    expect(authErrors[0]).toBeInstanceOf(WatchAuthError);
  });

  it("surfaces startup 401/503 errors, resubscribes cleanly at midnight, and keeps timers unrefed", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, text: async () => "nope" });
    await expect(runWatch({ siteUrl: SITE_URL, bearerToken: "x", onSnapshot: vi.fn(), log: vi.fn() })).rejects.toBeInstanceOf(WatchAuthError);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, text: async () => "nope" });
    await expect(runWatch({ siteUrl: SITE_URL, bearerToken: "x", onSnapshot: vi.fn(), log: vi.fn() })).rejects.toThrow(/503/);

    clock = LATE;
    const midnight = await start();
    deliverLegacyAll();
    expect(snapshots).toHaveLength(1);
    clock = new Date(2026, 8, 29, 0, 0, 5).getTime();
    vi.advanceTimersByTime(31 * 1000);
    client().named("goals:list")[0]!.onValue([]);
    expect(snapshots).toHaveLength(1);
    client().named("tasks:listTodayCompletedTasks")[0]!.onValue(DONE);
    expect(snapshots.at(-1)!.day).toBe("2026-09-29");
    await midnight.close();

    vi.useRealTimers();
    const realSetTimeout = globalThis.setTimeout;
    const unrefs: unknown[] = [];
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
      const h = realSetTimeout(fn, ms, ...rest) as unknown as { unref?: () => unknown };
      if (h?.unref) {
        const orig = h.unref.bind(h);
        h.unref = () => { unrefs.push(h); return orig(); };
      }
      return h;
    }) as unknown as typeof globalThis.setTimeout);
    try {
      FakeConvexClient.instances = [];
      const u = await start();
      expect(unrefs.length).toBeGreaterThan(0);
      await u.close();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("chunks >500 task links, skips empty link queries, and ignores stale link callbacks after change or close", async () => {
    const empty = await start();
    client().named("tasks:listBoardTasks")[0]!.onValue([]);
    client().named("tasks:listTodayCompletedTasks")[0]!.onValue([]);
    client().named("goals:list")[0]!.onValue([]);
    expect(client().named("goals:listLinks")).toHaveLength(0);
    expect(snapshots).toHaveLength(1);
    await empty.close();

    FakeConvexClient.instances = [];
    snapshots = [];
    const chunked = await start();
    client().named("tasks:listBoardTasks")[0]!.onValue(Array.from({ length: 501 }, (_, i) => ({ id: `t${i}`, title: "T" })));
    client().named("tasks:listTodayCompletedTasks")[0]!.onValue([]);
    client().named("goals:list")[0]!.onValue(GOALS);
    const [c1, c2] = client().named("goals:listLinks");
    expect((c1!.args as { taskIds: string[] }).taskIds).toHaveLength(500);
    expect((c2!.args as { taskIds: string[] }).taskIds).toHaveLength(1);
    c1!.onValue({ t0: "g1" });
    c2!.onValue({ t500: "g1" });
    expect(snapshots).toHaveLength(1);
    c1!.onError(new Error("first failed"));
    expect(snapshots[1]!.errors).toEqual(["goals:listLinks"]);

    // Updating tasks replaces subscriptions; stale callbacks are ignored.
    client().named("tasks:listBoardTasks")[0]!.onValue(BOARD);
    c1!.onValue({ t0: "stale" });
    expect(snapshots).toHaveLength(2);
    await chunked.close();
    void WATCH_HEARTBEAT_MS;
  });
});
