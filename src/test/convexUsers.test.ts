import { afterEach, describe, expect, it, vi } from "vitest";
import { claimLegacyData, cloudAccessState, getAccessState, requestCloudAccess } from "../../convex/users";
import { callHandler, createAuthedCtx } from "./convexDbStub";

function makeUsersDb(tables: Record<string, Array<Record<string, unknown>>> = {}, eqSpy?: (f: string, v: unknown) => unknown) {
  return {
    query: vi.fn((table: string) => ({
      withIndex: vi.fn((_idx: string, range: (q: { eq: (f: string, v: unknown) => unknown }) => unknown) => {
        range({ eq: (f, v) => (table !== "users" ? eqSpy?.(f, v) : undefined) ?? { f, v } });
        const rows = tables[table] ?? [];
        return { unique: vi.fn(async () => rows[0] ?? null), collect: vi.fn(async () => rows) };
      }),
    })),
    insert: vi.fn().mockResolvedValue("new-user-doc"),
    patch: vi.fn().mockResolvedValue(undefined),
  };
}

describe("convex/users", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("claims ownerless legacy rows across all six tables via owner index and records timestamp once", async () => {
    const eq = vi.fn((f: string, v: unknown) => ({ f, v }));
    const db = makeUsersDb({
      users: [{ _id: "user-doc", tokenIdentifier: "user-1", cloudAccess: true }],
      tasks: [{ _id: "t1" }], integrations: [{ _id: "i1" }], syncCursors: [{ _id: "c1" }],
      externalTaskMappings: [{ _id: "m1" }], reviewQueue: [{ _id: "r1" }], syncRuns: [{ _id: "s1" }],
    }, eq);
    vi.spyOn(Date, "now").mockReturnValue(1234567890);

    expect(await callHandler(claimLegacyData, createAuthedCtx(db))).toEqual({
      claimed: true, skipped: false, claimedAt: 1234567890,
      counts: { tasks: 1, integrations: 1, syncCursors: 1, externalTaskMappings: 1, reviewQueue: 1, syncRuns: 1 },
    });
    expect(eq).toHaveBeenCalledTimes(6);
    for (const c of eq.mock.calls) expect(c).toEqual(["ownerTokenIdentifier", undefined]);
    expect(db.patch).toHaveBeenCalledWith("user-doc", { legacyDataClaimedAt: 1234567890 });

    const doneDb = makeUsersDb({ users: [{ _id: "u", tokenIdentifier: "user-1", legacyDataClaimedAt: 42 }] });
    expect(await callHandler(claimLegacyData, createAuthedCtx(doneDb))).toEqual({ claimed: false, skipped: true });
    expect(doneDb.patch).not.toHaveBeenCalled();
  });

  it.each([
    ["unapproved user", { _id: "u", tokenIdentifier: "user-1" }],
    ["pending requester", { _id: "u", tokenIdentifier: "user-1", cloudAccess: false, cloudAccessRequestedAt: 10 }],
    ["missing user row", null],
  ] as const)("never claims legacy data for %s", async (_label, row) => {
    const db = makeUsersDb({ users: row ? [row] : [] });
    expect(await callHandler(claimLegacyData, createAuthedCtx(db))).toEqual({ claimed: false, skipped: true });
    expect(db.patch).not.toHaveBeenCalled();
  });

  it("maps cloudAccessState and handles requestCloudAccess / getAccessState transitions", async () => {
    expect(cloudAccessState(null)).toBe("none");
    expect(cloudAccessState({ cloudAccessRequestedAt: 5 })).toBe("pending");
    expect(cloudAccessState({ cloudAccess: true })).toBe("approved");

    const idCtx = (db: unknown) => ({
      db,
      auth: { getUserIdentity: vi.fn(async () => ({ tokenIdentifier: "user-1", email: "p@e.com", name: "P" })) },
    });

    vi.spyOn(Date, "now").mockReturnValue(500);
    const dbNew = makeUsersDb();
    expect(await callHandler(requestCloudAccess, idCtx(dbNew))).toEqual({ state: "pending", requestedAt: 500 });
    expect(dbNew.insert.mock.calls[0][1]).not.toHaveProperty("cloudAccess");

    vi.spyOn(Date, "now").mockReturnValue(700);
    const dbExisting = makeUsersDb({ users: [{ _id: "u", tokenIdentifier: "user-1" }] });
    expect(await callHandler(requestCloudAccess, idCtx(dbExisting))).toEqual({ state: "pending", requestedAt: 700 });

    const dbAgain = makeUsersDb({ users: [{ _id: "u", tokenIdentifier: "user-1", cloudAccessRequestedAt: 100 }] });
    expect(await callHandler(requestCloudAccess, idCtx(dbAgain))).toEqual({ state: "pending", requestedAt: 100 });
    expect(dbAgain.patch).not.toHaveBeenCalled();
    expect(await callHandler(getAccessState, idCtx(dbAgain))).toEqual({ state: "pending", requestedAt: 100, enforced: false });

    const dbApproved = makeUsersDb({ users: [{ _id: "u", tokenIdentifier: "user-1", cloudAccess: true }] });
    expect(await callHandler(requestCloudAccess, idCtx(dbApproved))).toEqual({ state: "approved", requestedAt: undefined });
    expect(await callHandler(getAccessState, idCtx(makeUsersDb()))).toEqual({ state: "none", requestedAt: undefined, enforced: false });
  });
});
