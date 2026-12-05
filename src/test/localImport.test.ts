import { describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { IMPORT_LIMITS } from "../../convex/localImport";
import { indexCatalogFromSchema, LocalDatabase } from "../../apps/mobile/src/store/local/localDatabase";
import { LocalRuntime } from "../../apps/mobile/src/store/local/localRuntime";
import { localModules } from "../../apps/mobile/src/store/local/localModules";
import {
  exportLocalWorkspaceRef,
  localUploadOverrides,
} from "../../apps/mobile/src/store/local/localUploadOverrides";
import { planUpload, UPLOAD_BATCH, uploadWorkspace, type ImportBatch } from "../../apps/mobile/src/lib/syncUpload";

// Goal progress comes from the write triggers, which setup.ts turns off.
vi.unmock("../../convex/writeServer");
const modules = import.meta.glob("../../convex/**/*.ts");
const CLOUD_OWNER = "cloud-user";

/** A phone's local workspace, running the server functions on the device. */
function phone() {
  return new LocalRuntime({
    db: new LocalDatabase(indexCatalogFromSchema(schema)),
    modules: localModules,
    overrides: localUploadOverrides,
    identity: { tokenIdentifier: "local|phone", subject: "phone", issuer: "local" },
    schedule: () => undefined,
  });
}

async function cloud(cloudAccess = true) {
  const root = convexTest(schema, modules);
  await root.run((ctx) => ctx.db.insert("users", { tokenIdentifier: CLOUD_OWNER, cloudAccess }));
  return { root, t: root.withIdentity({ tokenIdentifier: CLOUD_OWNER }) };
}

/** Two tasks on a goal (one done), one plain task, one deleted task. */
async function seededPhone() {
  const local = phone();
  await local.mutation(api.goals.upsert, { clientId: "goal-run", text: "Run a 10k", createdAt: 1_000 });
  const easy = await local.mutation(api.tasks.addTask, { title: "Easy run", deadline: "2030-01-10", time: "07:00" });
  const long = await local.mutation(api.tasks.addTask, { title: "Long run", tags: ["training"], priority: "p1" });
  await local.mutation(api.tasks.addTask, { title: "Buy shoes" });
  const gone = await local.mutation(api.tasks.addTask, { title: "Deleted" });
  await local.mutation(api.goals.setLink, { taskId: String(easy), goalClientId: "goal-run" });
  await local.mutation(api.goals.setLink, { taskId: String(long), goalClientId: "goal-run" });
  await local.mutation(api.tasks.completeTask, { taskId: easy as Id<"tasks"> });
  await local.mutation(api.tasks.deleteTask, { taskId: gone as Id<"tasks"> });
  return local;
}

async function cloudState(root: Awaited<ReturnType<typeof cloud>>["root"]) {
  return root.run(async (ctx) => {
    return {
      tasks: await ctx.db
        .query("tasks")
        .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", CLOUD_OWNER))
        .collect(),
      goals: await ctx.db
        .query("goals")
        .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", CLOUD_OWNER))
        .collect(),
      goalLinks: await ctx.db
        .query("goalLinks")
        .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", CLOUD_OWNER))
        .collect(),
      progress: await ctx.db
        .query("goalProgress")
        .withIndex("by_owner_goal", (q) => q.eq("ownerTokenIdentifier", CLOUD_OWNER).eq("goalClientId", "goal-run"))
        .unique(),
    };
  });
}

describe("local workspace upload", () => {
  it("moves tasks, goals and goal links, and leaves deleted tasks behind", async () => {
    const local = await seededPhone();
    const workspace = await local.query(exportLocalWorkspaceRef, {});
    expect(workspace.tasks.map((task) => task.title).sort()).toEqual(["Buy shoes", "Easy run", "Long run"]);

    const { root, t } = await cloud();
    const progress: Array<{ done: number; total: number }> = [];
    const cloudIds = await uploadWorkspace(
      workspace,
      (batch) => t.mutation(api.localImport.importBatch, batch),
      (step) => progress.push(step),
    );

    const state = await cloudState(root);
    expect(state.tasks).toHaveLength(3);
    expect(state.goals.map((goal) => goal.clientId)).toEqual(["goal-run"]);
    expect(state.goalLinks.map((link) => link.taskId).sort()).toEqual(
      workspace.goalLinks.map((link) => cloudIds.get(link.taskLocalId)).sort(),
    );
    // The trigger derived goal progress from the imported rows.
    expect(state.progress).toMatchObject({ total: 2, done: 1 });
    expect(progress.at(-1)).toEqual({ done: 6, total: 6 });

    // Times, order and fields survive the move; the owner is the account.
    for (const exported of workspace.tasks) {
      const uploaded = state.tasks.find((task) => String(task._id) === cloudIds.get(exported.localId));
      expect(uploaded).toMatchObject({
        title: exported.title,
        createdAt: exported.createdAt,
        updatedAt: exported.updatedAt,
        position: exported.position,
        ownerTokenIdentifier: CLOUD_OWNER,
        createdBy: CLOUD_OWNER,
      });
      expect(uploaded?.completedAt).toBe(exported.completedAt);
      expect(uploaded?.deadline).toBe(exported.deadline);
      expect(uploaded?.time).toBe(exported.time);
    }
  });

  it("adds nothing when the same upload runs again", async () => {
    const local = await seededPhone();
    const workspace = await local.query(exportLocalWorkspaceRef, {});
    const { root, t } = await cloud();
    const importBatch = (batch: ImportBatch) => t.mutation(api.localImport.importBatch, batch);

    const first = await uploadWorkspace(workspace, importBatch);
    const second = await uploadWorkspace(workspace, importBatch);

    expect([...second]).toEqual([...first]);
    const state = await cloudState(root);
    expect(state.tasks).toHaveLength(3);
    expect(state.goals).toHaveLength(1);
    expect(state.goalLinks).toHaveLength(2);
    expect(state.progress).toMatchObject({ total: 2, done: 1 });
  });

  it("appends to an account that already has data", async () => {
    const { root, t } = await cloud();
    await t.mutation(api.tasks.addTask, { title: "Made on the web" });
    const workspace = await (await seededPhone()).query(exportLocalWorkspaceRef, {});
    await uploadWorkspace(workspace, (batch) => t.mutation(api.localImport.importBatch, batch));
    expect((await cloudState(root)).tasks.map((task) => task.title).sort()).toEqual([
      "Buy shoes",
      "Easy run",
      "Long run",
      "Made on the web",
    ]);
  });

  it("refuses an account that is not approved", async () => {
    const { t } = await cloud(false);
    const error = await t
      .mutation(api.localImport.importBatch, { goals: [], tasks: [], goalLinks: [] })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<string>).data).toBe("cloud_access_required");
  });

  it("refuses batches larger than the client sends", async () => {
    expect(UPLOAD_BATCH).toEqual(IMPORT_LIMITS);
    const { t } = await cloud();
    const task = { localId: "x", title: "x", position: 0, createdAt: 1, updatedAt: 1 };
    const tasks = Array.from({ length: IMPORT_LIMITS.tasks + 1 }, (_, index) => ({ ...task, localId: `t${index}` }));
    await expect(t.mutation(api.localImport.importBatch, { goals: [], tasks, goalLinks: [] })).rejects.toThrow(
      "import_batch_too_large",
    );
  });

  it("sends goals before tasks and links after both", () => {
    const task = { localId: "x", title: "x", position: 0, createdAt: 1, updatedAt: 1 };
    const batches = planUpload({
      goals: [{ clientId: "g", text: "g", createdAt: 1, updatedAt: 1 }],
      tasks: Array.from({ length: UPLOAD_BATCH.tasks + 1 }, (_, index) => ({ ...task, localId: `t${index}` })),
      goalLinks: [{ taskLocalId: "t0", goalClientId: "g" }],
      images: [{ taskLocalId: "t0", taskImageId: "taskImages_a" }],
    });
    expect(batches.map((batch) => [batch.goals.length, batch.tasks.length, batch.goalLinks.length])).toEqual([
      [1, 0, 0],
      [0, UPLOAD_BATCH.tasks, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
  });
});
