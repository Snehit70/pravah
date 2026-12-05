import { describe, expect, it, vi } from "vitest";

import {
  claimLegacyData,
  cloudAccessState,
  getAccessState,
  requestCloudAccess,
} from "../../convex/users";

type InternalHandler<TArgs, TResult> = {
  _handler: (ctx: unknown, args: TArgs) => Promise<TResult>;
};

const claimLegacyDataHandler = (
  claimLegacyData as unknown as InternalHandler<
    Record<string, never>,
    {
      claimed: boolean;
      skipped: boolean;
      counts?: Record<string, number>;
      claimedAt?: number;
    }
  >
)._handler;

function createAuthedCtx(db: unknown, tokenIdentifier = "user-1") {
  return {
    db,
    auth: {
      getUserIdentity: vi.fn().mockResolvedValue({ tokenIdentifier }),
    },
  };
}

describe("convex/users claimLegacyData", () => {
  it("claims rows missing ownerTokenIdentifier and records the migration timestamp", async () => {
    const user = { _id: "user-doc", tokenIdentifier: "user-1", cloudAccess: true };
    // The owner index already filters to ownerless rows.
    const tasks = [{ _id: "task-1" }];
    const integrations = [{ _id: "integration-1" }];
    const syncCursors = [{ _id: "cursor-1" }];
    const externalTaskMappings = [{ _id: "mapping-1" }];
    const reviewQueue = [{ _id: "review-1" }];
    const syncRuns = [{ _id: "run-1" }];

    const byTokenUnique = vi.fn().mockResolvedValue(user);
    const eq = vi.fn((field: string, value: unknown) => ({ field, value }));
    const db = {
      query: vi.fn((table: string) => {
        if (table === "users") {
          return {
            withIndex: vi.fn(() => ({
              unique: byTokenUnique,
            })),
          };
        }
        const rowsByTable: Record<string, Array<Record<string, unknown>>> = {
          tasks,
          integrations,
          syncCursors,
          externalTaskMappings,
          reviewQueue,
          syncRuns,
        };
        return {
          withIndex: vi.fn((_index: string, range: (q: { eq: typeof eq }) => unknown) => {
            range({ eq });
            return { collect: vi.fn().mockResolvedValue(rowsByTable[table] ?? []) };
          }),
        };
      }),
      patch: vi.fn().mockResolvedValue(undefined),
    };

    const now = vi.spyOn(Date, "now").mockReturnValue(1234567890);
    const result = await claimLegacyDataHandler(createAuthedCtx(db), {});

    expect(result).toEqual({
      claimed: true,
      skipped: false,
      claimedAt: 1234567890,
      counts: {
        tasks: 1,
        integrations: 1,
        syncCursors: 1,
        externalTaskMappings: 1,
        reviewQueue: 1,
        syncRuns: 1,
      },
    });
    expect(db.patch).toHaveBeenCalledWith("task-1", { ownerTokenIdentifier: "user-1" });
    expect(db.patch).toHaveBeenCalledWith("integration-1", { ownerTokenIdentifier: "user-1" });
    expect(db.patch).toHaveBeenCalledWith("cursor-1", { ownerTokenIdentifier: "user-1" });
    expect(db.patch).toHaveBeenCalledWith("mapping-1", { ownerTokenIdentifier: "user-1" });
    expect(db.patch).toHaveBeenCalledWith("review-1", { ownerTokenIdentifier: "user-1" });
    expect(db.patch).toHaveBeenCalledWith("run-1", { ownerTokenIdentifier: "user-1" });
    expect(db.patch).toHaveBeenCalledWith("user-doc", { legacyDataClaimedAt: 1234567890 });
    // Every table is read through its owner index, never a full scan.
    expect(eq).toHaveBeenCalledTimes(6);
    for (const call of eq.mock.calls) {
      expect(call).toEqual(["ownerTokenIdentifier", undefined]);
    }
    now.mockRestore();
  });

  it("skips the claim when the current user already completed migration", async () => {
    const db = {
      query: vi.fn((table: string) => {
        if (table !== "users") throw new Error(`unexpected table ${table}`);
        return {
          withIndex: vi.fn(() => ({
            unique: vi.fn().mockResolvedValue({
              _id: "user-doc",
              tokenIdentifier: "user-1",
              legacyDataClaimedAt: 42,
            }),
          })),
        };
      }),
      patch: vi.fn().mockResolvedValue(undefined),
    };

    const result = await claimLegacyDataHandler(createAuthedCtx(db), {});

    expect(result).toEqual({
      claimed: false,
      skipped: true,
    });
    expect(db.patch).not.toHaveBeenCalled();
  });
});

function usersOnlyDb(user: Record<string, unknown> | null) {
  return {
    query: vi.fn((table: string) => {
      if (table !== "users") throw new Error(`unexpected table ${table}`);
      return {
        withIndex: vi.fn(() => ({
          unique: vi.fn().mockResolvedValue(user),
        })),
      };
    }),
    insert: vi.fn().mockResolvedValue("new-user-doc"),
    patch: vi.fn().mockResolvedValue(undefined),
  };
}

describe("convex/users claimLegacyData access", () => {
  it("never claims for a user who is not approved for cloud sync", async () => {
    const db = usersOnlyDb({ _id: "user-doc", tokenIdentifier: "user-1" });

    const result = await claimLegacyDataHandler(createAuthedCtx(db), {});

    expect(result).toEqual({ claimed: false, skipped: true });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.patch).not.toHaveBeenCalled();
  });

  it("never claims for a pending requester", async () => {
    const db = usersOnlyDb({
      _id: "user-doc",
      tokenIdentifier: "user-1",
      cloudAccess: false,
      cloudAccessRequestedAt: 10,
    });

    const result = await claimLegacyDataHandler(createAuthedCtx(db), {});

    expect(result).toEqual({ claimed: false, skipped: true });
    expect(db.patch).not.toHaveBeenCalled();
  });

  it("never claims when the user row does not exist yet", async () => {
    const db = usersOnlyDb(null);

    const result = await claimLegacyDataHandler(createAuthedCtx(db), {});

    expect(result).toEqual({ claimed: false, skipped: true });
    expect(db.patch).not.toHaveBeenCalled();
  });
});

describe("convex/users cloudAccessState", () => {
  it("maps a users row to none, pending or approved", () => {
    expect(cloudAccessState(null)).toBe("none");
    expect(cloudAccessState({})).toBe("none");
    expect(cloudAccessState({ cloudAccess: false })).toBe("none");
    expect(cloudAccessState({ cloudAccessRequestedAt: 5 })).toBe("pending");
    expect(cloudAccessState({ cloudAccess: false, cloudAccessRequestedAt: 5 })).toBe("pending");
    expect(cloudAccessState({ cloudAccess: true })).toBe("approved");
    expect(cloudAccessState({ cloudAccess: true, cloudAccessRequestedAt: 5 })).toBe("approved");
  });
});

type AccessResult = { state: "none" | "pending" | "approved"; requestedAt?: number };

const requestCloudAccessHandler = (
  requestCloudAccess as unknown as InternalHandler<Record<string, never>, AccessResult>
)._handler;
const getAccessStateHandler = (
  getAccessState as unknown as InternalHandler<Record<string, never>, AccessResult>
)._handler;

function createIdentityCtx(db: unknown) {
  return {
    db,
    auth: {
      getUserIdentity: vi.fn().mockResolvedValue({
        tokenIdentifier: "user-1",
        email: "person@example.com",
        name: "Person",
      }),
    },
  };
}

describe("convex/users requestCloudAccess", () => {
  it("creates a pending users row when the requester has none", async () => {
    const db = usersOnlyDb(null);
    const now = vi.spyOn(Date, "now").mockReturnValue(500);

    const result = await requestCloudAccessHandler(createIdentityCtx(db), {});

    expect(result).toEqual({ state: "pending", requestedAt: 500 });
    expect(db.insert).toHaveBeenCalledWith("users", {
      tokenIdentifier: "user-1",
      email: "person@example.com",
      image: undefined,
      name: "Person",
      cloudAccessRequestedAt: 500,
    });
    expect(db.insert.mock.calls[0][1]).not.toHaveProperty("cloudAccess");
    now.mockRestore();
  });

  it("stamps the request time on an existing row without approving it", async () => {
    const db = usersOnlyDb({ _id: "user-doc", tokenIdentifier: "user-1" });
    const now = vi.spyOn(Date, "now").mockReturnValue(700);

    const result = await requestCloudAccessHandler(createIdentityCtx(db), {});

    expect(result).toEqual({ state: "pending", requestedAt: 700 });
    expect(db.patch).toHaveBeenCalledWith("user-doc", { cloudAccessRequestedAt: 700 });
    now.mockRestore();
  });

  it("keeps the first request time when asked again", async () => {
    const db = usersOnlyDb({ _id: "user-doc", tokenIdentifier: "user-1", cloudAccessRequestedAt: 100 });

    const result = await requestCloudAccessHandler(createIdentityCtx(db), {});

    expect(result).toEqual({ state: "pending", requestedAt: 100 });
    expect(db.patch).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("reports an approved user as approved and writes nothing", async () => {
    const db = usersOnlyDb({ _id: "user-doc", tokenIdentifier: "user-1", cloudAccess: true });

    const result = await requestCloudAccessHandler(createIdentityCtx(db), {});

    expect(result).toEqual({ state: "approved", requestedAt: undefined });
    expect(db.patch).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });
});

describe("convex/users getAccessState", () => {
  it("reads the state without writing", async () => {
    const db = usersOnlyDb({ _id: "user-doc", tokenIdentifier: "user-1", cloudAccessRequestedAt: 42 });

    const result = await getAccessStateHandler(createIdentityCtx(db), {});

    expect(result).toEqual({ state: "pending", requestedAt: 42, enforced: false });
    expect(db.patch).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("reports none for a signed-in user with no row", async () => {
    const db = usersOnlyDb(null);

    const result = await getAccessStateHandler(createIdentityCtx(db), {});

    expect(result).toEqual({ state: "none", requestedAt: undefined, enforced: false });
  });
});
