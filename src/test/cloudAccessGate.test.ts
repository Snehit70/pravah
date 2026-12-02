import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";

const modules = import.meta.glob("../../convex/**/*.ts");
const OWNER = "owner-1";

async function deployment(cloudAccess?: boolean) {
  const root = convexTest(schema, modules);
  await root.run((ctx) =>
    ctx.db.insert("users", cloudAccess === undefined ? { tokenIdentifier: OWNER } : { tokenIdentifier: OWNER, cloudAccess }),
  );
  return { root, t: root.withIdentity({ tokenIdentifier: OWNER }) };
}

function setAccess(root: Awaited<ReturnType<typeof deployment>>["root"], cloudAccess: boolean) {
  return root.run(async (ctx) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", OWNER))
      .unique();
    await ctx.db.patch(user!._id, { cloudAccess });
  });
}

async function refusal(call: Promise<unknown>) {
  const error = await call.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ConvexError);
  return (error as ConvexError<string>).data;
}

describe("cloud access gate, off (the default)", () => {
  it("lets an unapproved owner use the cloud as before", async () => {
    const { t } = await deployment();
    await t.mutation(api.tasks.addTask, { title: "Before the gate" });
    expect(await t.query(api.users.getAccessState, {})).toEqual({
      state: "none",
      requestedAt: undefined,
      enforced: false,
    });
  });
});

describe("cloud access gate, enforced", () => {
  beforeEach(() => {
    vi.stubEnv("CLOUD_ACCESS_ENFORCED", "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("turns away an unapproved owner from queries, mutations and actions", async () => {
    const { t } = await deployment(false);
    expect(await refusal(t.mutation(api.tasks.addTask, { title: "Nope" }))).toBe("cloud_access_required");
    expect(await refusal(t.query(api.tasks.listTasks, {}))).toBe("cloud_access_required");
    // Actions check through an internal query. The gate runs before the
    // empty-capabilities error.
    expect(
      await refusal(t.action(api.googleAccounts.createLinkUrl, { capabilities: [], returnTo: "mobile" })),
    ).toBe("cloud_access_required");
  });

  it("still lets an unapproved user sign in, ask for access and see the answer", async () => {
    const { t } = await deployment();
    await t.mutation(api.users.store, {});
    const requested = await t.mutation(api.users.requestCloudAccess, {});
    expect(requested.state).toBe("pending");
    expect(await t.query(api.users.getAccessState, {})).toMatchObject({ state: "pending", enforced: true });
  });

  it("lets an approved owner through", async () => {
    const { t } = await deployment(true);
    await t.mutation(api.tasks.addTask, { title: "Approved" });
    expect((await t.query(api.tasks.listTasks, {})).map((task) => task.title)).toEqual(["Approved"]);
  });

  it("stops automation credentials and token exchange when approval is taken back", async () => {
    const { root, t } = await deployment(true);
    const first = await t.mutation(api.automation.issueBootstrapToken, { label: "cli", scopes: ["tasks:read"] });
    const second = await t.mutation(api.automation.issueBootstrapToken, { label: "cli-2", scopes: ["tasks:read"] });
    const { credential } = await t.mutation(api.automation.exchangeBootstrapToken, {
      bootstrapToken: first.bootstrapToken,
    });
    expect(await t.query(api.automation.resolveAutomationCredential, { credentialSecret: credential.secret })).toMatchObject(
      { ownerTokenIdentifier: OWNER },
    );

    await setAccess(root, false);
    expect(await t.query(api.automation.resolveAutomationCredential, { credentialSecret: credential.secret })).toBeNull();
    // The usage write is public too: no lastUsedAt, no audit event.
    await expect(
      root.mutation(api.automation.markCredentialUsed, { credentialSecret: credential.secret }),
    ).rejects.toThrow("Credential not found");
    const used = await root.run((ctx) => ctx.db.query("automationCredentials").collect());
    expect(used.every((row) => row.lastUsedAt === undefined)).toBe(true);
    expect(
      await refusal(t.mutation(api.automation.exchangeBootstrapToken, { bootstrapToken: second.bootstrapToken })),
    ).toBe("cloud_access_required");
  });

  it("treats an unapproved owner as signed out on the widget", async () => {
    const { root, t } = await deployment(true);
    const taskId = await t.mutation(api.tasks.addTask, { title: "From the widget" });
    await setAccess(root, false);
    expect(await t.mutation(api.tasks.completeTaskFromWidget, { taskId: String(taskId) })).toBe("unauthenticated");
  });
});

describe("cloud access backfill", () => {
  it("approves everyone who used the cloud and leaves local-mode requests pending", async () => {
    const root = convexTest(schema, modules);
    await root.run(async (ctx) => {
      // Signed up on the cloud before local mode: approved.
      await ctx.db.insert("users", { tokenIdentifier: "web-user" });
      // Asked for sync from a local workspace, no cloud data: stays pending.
      await ctx.db.insert("users", { tokenIdentifier: "requester", cloudAccessRequestedAt: 5 });
      // Asked for sync but already has cloud data: approved.
      await ctx.db.insert("users", { tokenIdentifier: "requester-with-data", cloudAccessRequestedAt: 5 });
      // Turned off by hand: left alone.
      await ctx.db.insert("users", { tokenIdentifier: "blocked" });
      await ctx.db.patch(
        (await ctx.db
          .query("users")
          .withIndex("by_token", (q) => q.eq("tokenIdentifier", "blocked"))
          .unique())!._id,
        { cloudAccess: false },
      );
    });
    await root.withIdentity({ tokenIdentifier: "requester-with-data" }).mutation(api.tasks.addTask, { title: "Mine" });
    // Data with no users row: gets an approved row.
    await root.withIdentity({ tokenIdentifier: "rowless" }).mutation(api.goals.upsert, {
      clientId: "goal-1",
      text: "A goal",
      createdAt: 1,
    });
    await root.run(async (ctx) => {
      const rowless = await ctx.db
        .query("users")
        .withIndex("by_token", (q) => q.eq("tokenIdentifier", "rowless"))
        .unique();
      if (rowless) await ctx.db.delete(rowless._id);
    });

    expect(await root.mutation(internal.users.backfillCloudAccess, {})).toEqual({ owners: 2, approved: 2, created: 1 });
    // Idempotent.
    expect(await root.mutation(internal.users.backfillCloudAccess, {})).toEqual({ owners: 2, approved: 0, created: 0 });

    const access = await root.run(async (ctx) =>
      Object.fromEntries((await ctx.db.query("users").collect()).map((user) => [user.tokenIdentifier, user.cloudAccess])),
    );
    expect(access).toEqual({
      "web-user": true,
      requester: undefined,
      "requester-with-data": true,
      blocked: false,
      rowless: true,
    });
  });
});
