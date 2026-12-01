import { describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { makeFunctionReference, type FunctionReference, type GenericDatabaseWriter, type PaginationResult } from "convex/server";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import type { DataModel, Doc } from "../../convex/_generated/dataModel";
import {
  indexCatalogFromSchema,
  LocalDatabase,
  type LocalDoc,
} from "../../apps/mobile/src/store/local/localDatabase";
import { CloudOnlyError, LocalRuntime } from "../../apps/mobile/src/store/local/localRuntime";
import { localModules } from "../../apps/mobile/src/store/local/localModules";

vi.unmock("../../convex/writeServer");

const modules = import.meta.glob("../../convex/**/*.ts");
const OWNER = "owner";

type AnyQuery = FunctionReference<"query", "public">;
type AnyMutation = FunctionReference<"mutation", "public">;
type Db = GenericDatabaseWriter<DataModel>;
type Call = (ref: unknown, args: unknown) => Promise<unknown>;

/** The two backends under comparison, behind one calling surface. */
type Driver = {
  query<Q extends AnyQuery>(ref: Q, args: Q["_args"]): Promise<Q["_returnType"]>;
  mutation<M extends AnyMutation>(ref: M, args: M["_args"]): Promise<M["_returnType"]>;
};

function driverFrom(query: Call, mutation: Call): Driver {
  return {
    query: <Q extends AnyQuery>(ref: Q, args: Q["_args"]) => query(ref, args) as Promise<Q["_returnType"]>,
    mutation: <M extends AnyMutation>(ref: M, args: M["_args"]) => mutation(ref, args) as Promise<M["_returnType"]>,
  };
}

function convexDriver(): Driver {
  const t = convexTest(schema, modules).withIdentity({ tokenIdentifier: OWNER });
  return driverFrom(t.query as unknown as Call, t.mutation as unknown as Call);
}

/**
 * convex-test numbers IDs in creation order, so anything sorted by an ID
 * field comes out in creation order there. Sequential local IDs keep that
 * order, so the scripts compare behaviour rather than random ID order.
 */
function newLocalDatabase() {
  let seq = 0;
  return new LocalDatabase(indexCatalogFromSchema(schema), [], () => (seq += 1).toString(36).padStart(26, "0"));
}

function localRuntime() {
  const db = newLocalDatabase();
  return new LocalRuntime({
    db,
    modules: localModules,
    identity: { tokenIdentifier: OWNER, subject: OWNER, issuer: "local" },
    schedule: () => undefined,
  });
}

function localDriver(): Driver {
  const runtime = localRuntime();
  return driverFrom(
    (ref, args) => runtime.query(ref as AnyQuery, args as never),
    (ref, args) => runtime.mutation(ref as AnyMutation, args as never),
  );
}

// convex-test IDs are a zero-padded counter plus the table name; local IDs
// are the table name, "_" and 26 base-36 characters.
const ID_PATTERN = /\b(?:\d{16,}[a-zA-Z]+|[a-zA-Z]+_[0-9a-z]{26})\b/g;
const TIME_KEY = /(?:At|_creationTime)$/;
const OPAQUE_KEYS = new Set(["operationId", "continueCursor", "splitCursor"]);

/**
 * Makes one run's output comparable with the other's: IDs become #1, #2, ...
 * in order of first appearance, timestamps and opaque tokens become markers.
 */
function normalizer() {
  const ids = new Map<string, string>();
  const mapIds = (text: string) =>
    text.replace(ID_PATTERN, (id) => {
      if (!ids.has(id)) ids.set(id, `#${ids.size + 1}`);
      return ids.get(id)!;
    });
  const normalize = (value: unknown, key = ""): unknown => {
    if (OPAQUE_KEYS.has(key) && value !== null && value !== undefined) return "<opaque>";
    if (typeof value === "number" && TIME_KEY.test(key)) return "<time>";
    if (typeof value === "string") {
      if (key === "planToken") return normalize(JSON.parse(value));
      return mapIds(value);
    }
    if (Array.isArray(value)) return value.map((item) => normalize(item));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([inner, innerValue]) => [mapIds(inner), normalize(innerValue, inner)]),
      );
    }
    return value;
  };
  return normalize;
}

type Script = (driver: Driver, record: (value: unknown) => void) => Promise<void>;

async function attempt<T>(run: () => Promise<T>) {
  try {
    return { ok: await run() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function transcript(driver: Driver, script: Script) {
  const normalize = normalizer();
  const out: unknown[] = [];
  await script(driver, (value) => out.push(normalize(value)));
  return out;
}

async function expectParity(script: Script) {
  const server = await transcript(convexDriver(), script);
  const local = await transcript(localDriver(), script);
  expect(local).toEqual(server);
  return server;
}

const TIMELINE = { startDate: "2026-11-25", endDate: "2026-12-20" };

describe("local runtime matches the Convex functions it runs", () => {
  it("task lifecycle: create, order, move, edit, complete, reopen, delete, restore", async () => {
    const out = await expectParity(async (d, record) => {
      const inbox = await d.mutation(api.tasks.addTask, { title: "Inbox one" });
      const first = await d.mutation(api.tasks.addTask, {
        title: "Dated",
        deadline: "2026-12-02",
        time: "09:00",
        priority: "p1",
        tags: ["work"],
        estimatedMinutes: 30,
      });
      const second = await d.mutation(api.tasks.addTask, { title: "Dated two", deadline: "2026-12-02" });
      record(await d.query(api.tasks.listTasks, {}));
      record(await d.query(api.tasks.getTimeline, TIMELINE));

      await d.mutation(api.tasks.reorderTasks, { date: "2026-12-02", taskIds: [second, first] });
      await d.mutation(api.tasks.shiftScheduledTaskPosition, { taskId: second, direction: "down" });
      await d.mutation(api.tasks.moveTask, { taskId: inbox, targetDate: "2026-12-03" });
      await d.mutation(api.tasks.updateTask, { taskId: first, title: "Renamed", description: "notes", time: null });
      record(await d.query(api.tasks.getTimeline, TIMELINE));

      await d.mutation(api.tasks.completeTask, { taskId: second });
      record(
        await d.query(api.tasks.listTodayCompletedTasks, { dayStartMs: 0, dayEndMs: Number.MAX_SAFE_INTEGER }),
      );
      await d.mutation(api.tasks.reopenTask, { taskId: second });
      await d.mutation(api.tasks.unscheduleTask, { taskId: inbox });
      await d.mutation(api.tasks.softDeleteTask, { taskId: first });
      record(await d.query(api.tasks.listTasks, { status: "cancelled" }));
      await d.mutation(api.tasks.restoreTask, { taskId: first });
      record(await attempt(() => d.mutation(api.tasks.reorderTasks, { date: "2026-12-09", taskIds: [first] })));
      record(await d.mutation(api.tasks.completeTaskFromWidget, { taskId: "not-a-task-id" }));
      record(await d.mutation(api.tasks.completeTaskFromWidget, { taskId: second }));
      record(await d.query(api.tasks.listTasks, {}));
      record(await d.query(api.tasks.getTimeline, TIMELINE));
    });
    expect(out.length).toBeGreaterThan(5);
  });

  it("inbox batches: bulk create with replay, reorder, bulk delete, restore, undo", async () => {
    await expectParity(async (d, record) => {
      const request: typeof api.tasks.bulkCreateTasks._args = {
        idempotencyKey: "bulk-1",
        tasks: [{ title: "A" }, { title: "B", priority: "p2" }, { title: "C", deadline: "2026-12-04" }],
      };
      const created = await d.mutation(api.tasks.bulkCreateTasks, request);
      record(created);
      record(await d.mutation(api.tasks.bulkCreateTasks, request));
      const [a, b, c] = created.taskIds;
      await d.mutation(api.tasks.reorderInboxTasks, { taskIds: [b, a] });
      record(await d.query(api.tasks.listTasks, { status: "inbox" }));
      await d.mutation(api.tasks.bulkSoftDeleteInboxTasks, { taskIds: [a, b] });
      record(await d.query(api.tasks.listTasks, { status: "inbox" }));
      await d.mutation(api.tasks.restoreInboxTasks, { taskIds: [a, b] });
      await d.mutation(api.tasks.rescheduleTasks, { updates: [{ taskId: a, deadline: "2026-12-05" }] });
      record(await d.query(api.tasks.getTimeline, TIMELINE));
      await d.mutation(api.tasks.undoBulkCreateTasks, { taskIds: [a, b, c] });
      record(await d.query(api.tasks.listTasks, {}));
    });
  });

  it("goals: links, progress, paginated goal tasks, settle, reopen, remove", async () => {
    await expectParity(async (d, record) => {
      await d.mutation(api.goals.upsert, {
        clientId: "g1",
        text: "Ship",
        deadline: "2026-12-20",
        priority: "p1",
        createdAt: 1,
      });
      await d.mutation(api.goals.upsert, { clientId: "g2", text: "Rest", createdAt: 2 });
      const created = await d.mutation(api.tasks.bulkCreateTasks, {
        idempotencyKey: "goal-bulk",
        tasks: [
          { title: "A", goalClientId: "g1", deadline: "2026-12-03" },
          { title: "B", goalClientId: "g1" },
          { title: "C", goalClientId: "g1" },
          { title: "D" },
        ],
      });
      const [, , , d4] = created.taskIds;
      await d.mutation(api.goals.setLink, { taskId: d4, goalClientId: "g2" });
      await d.mutation(api.goalProgress.prepare, {});
      record(await d.query(api.goalProgress.list, {}));
      record(await d.query(api.goals.list, {}));
      record(await d.query(api.goals.listLinks, {}));

      let cursor: string | null = null;
      for (let page = 0; page < 4; page += 1) {
        const result: typeof api.goals.listTasks._returnType = await d.query(api.goals.listTasks, {
          goalClientId: "g1",
          paginationOpts: { numItems: 2, cursor },
        });
        record(result);
        if (result.isDone) break;
        cursor = result.continueCursor;
      }

      record(await attempt(() => d.mutation(api.goals.settle, { clientId: "g1" })));
      record(await attempt(() => d.mutation(api.goals.settle, { clientId: "g1", completeOpenTasks: true, expectedOpenTaskCount: 1 })));
      record(await d.mutation(api.goals.settle, { clientId: "g1", completeOpenTasks: true, expectedOpenTaskCount: 3 }));
      record(await d.query(api.goalProgress.list, {}));
      await d.mutation(api.goals.reopen, { clientId: "g1" });
      await d.mutation(api.goals.remove, { clientId: "g2" });
      record(await d.query(api.goals.list, {}));
      record(await d.query(api.goals.listLinks, {}));
      record(await d.query(api.goalProgress.list, {}));
      record(await d.query(api.tasks.listTasks, {}));
    });
  });

  it("overdue reflow: preview, apply and undo", async () => {
    await expectParity(async (d, record) => {
      await d.mutation(api.goals.upsert, { clientId: "g1", text: "Launch", deadline: "2026-12-08", createdAt: 1 });
      const linked = await d.mutation(api.tasks.addTask, { title: "Linked", deadline: "2026-12-01" });
      await d.mutation(api.goals.setLink, { taskId: linked, goalClientId: "g1" });
      await d.mutation(api.tasks.addTask, { title: "Old one", deadline: "2026-12-02", estimatedMinutes: 60 });
      await d.mutation(api.tasks.addTask, { title: "Old two", deadline: "2026-12-05" });
      await d.mutation(api.tasks.addTask, { title: "Today", deadline: "2026-12-10" });

      const preview = await d.query(api.overdueReflow.preview, { today: "2026-12-10" });
      record(preview);
      const applied = await d.mutation(api.overdueReflow.apply, {
        planToken: preview.planToken,
        today: "2026-12-10",
        goalIdsToMoveDeadlines: ["g1"],
      });
      record(applied);
      record(await d.query(api.tasks.getTimeline, TIMELINE));
      record(await d.query(api.goals.list, {}));
      record(await attempt(() => d.mutation(api.overdueReflow.apply, { planToken: preview.planToken, today: "2026-12-10" })));
      record(await d.mutation(api.overdueReflow.undo, { operationId: applied.operationId }));
      record(await d.query(api.tasks.getTimeline, TIMELINE));
      record(await d.query(api.goals.list, {}));
    });
  });
});

/** Runs a raw ctx.db script in one committed transaction. */
type DbScript = (db: Db) => Promise<unknown>;

async function onConvex(script: DbScript) {
  return convexTest(schema, modules).run((ctx) => script(ctx.db as unknown as Db));
}

async function onLocal(script: DbScript) {
  const db = newLocalDatabase();
  const tx = db.begin(true);
  const result = await script(tx.api as unknown as Db);
  tx.commit();
  return result;
}

/** Runs each step in its own transaction, as separate Convex functions would. */
type DbSession = (step: <T>(script: (db: Db) => Promise<T>) => Promise<T>) => Promise<unknown>;

async function expectDbSessionParity(session: DbSession) {
  const t = convexTest(schema, modules);
  const server = normalizer()(await session((script) => t.run((ctx) => script(ctx.db as unknown as Db))));
  const db = newLocalDatabase();
  const local = normalizer()(
    await session(async (script) => {
      const tx = db.begin(true);
      const result = await script(tx.api as unknown as Db);
      tx.commit();
      return result;
    }),
  );
  expect(local).toEqual(server);
}

async function expectDbParity(script: DbScript) {
  const server = normalizer()(await onConvex(script));
  const local = normalizer()(await onLocal(script));
  expect(local).toEqual(server);
}

const baseTask = { ownerTokenIdentifier: OWNER, createdAt: 1, updatedAt: 1, createdBy: "test" };

describe("local database matches Convex query semantics", () => {
  it("orders by index fields, then creation time, and honours ranges", async () => {
    await expectDbParity(async (db) => {
      for (const [title, position, owner] of [
        ["b", 2, OWNER],
        ["a", 1, OWNER],
        ["c", 3, "other"],
        ["a", 4, OWNER],
      ] as const) {
        await db.insert("tasks", { ...baseTask, title, position, ownerTokenIdentifier: owner });
      }
      const pick = (rows: Array<{ title: string; position: number } | null>) => rows.map((row) => (row ? `${row.title}${row.position}` : null));
      return {
        byTitle: pick(await db.query("tasks").withIndex("by_owner_title", (q) => q.eq("ownerTokenIdentifier", OWNER)).collect()),
        desc: pick(await db.query("tasks").withIndex("by_owner_title", (q) => q.eq("ownerTokenIdentifier", OWNER)).order("desc").collect()),
        range: pick(
          await db
            .query("tasks")
            .withIndex("by_owner_title", (q) => q.eq("ownerTokenIdentifier", OWNER).gt("title", "a").lte("title", "c"))
            .collect(),
        ),
        creation: pick(await db.query("tasks").order("desc").take(2)),
        filtered: pick(
          await db
            .query("tasks")
            .filter((q) => q.or(q.eq(q.field("title"), "c"), q.and(q.neq(q.field("position"), 1), q.lt(q.field("position"), 3))))
            .collect(),
        ),
        first: pick([await db.query("tasks").withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", "other")).first()]),
        missing: await db.query("tasks").withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", "nobody")).first(),
        uniqueOne: pick([await db.query("tasks").withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", "other")).unique()]),
        uniqueMany: await db
          .query("tasks")
          .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", OWNER))
          .unique()
          .then(() => "no error", () => "throws"),
      };
    });
  });

  it("treats missing fields as lowest in index ranges", async () => {
    await expectDbParity(async (db) => {
      await db.insert("tasks", { ...baseTask, title: "live", position: 1 });
      await db.insert("tasks", { ...baseTask, title: "gone", position: 2, cancelledAt: 50 });
      await db.insert("tasks", { ...baseTask, title: "older", position: 3, cancelledAt: 10 });
      const rows = await db.query("tasks").withIndex("by_cancelled_at", (q) => q.gte("cancelledAt", 0).lt("cancelledAt", 40)).collect();
      const all = await db.query("tasks").withIndex("by_cancelled_at").collect();
      return { rows: rows.map((r) => r.title), all: all.map((r) => r.title) };
    });
  });

  it("paginates with continue cursors until done", async () => {
    // Convex allows one paginate() per function, so each page is its own run.
    await expectDbSessionParity(async (step) => {
      await step(async (db) => {
        for (let position = 0; position < 5; position += 1) {
          await db.insert("tasks", { ...baseTask, title: `t${position}`, position });
        }
      });
      const pages: unknown[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 5; i += 1) {
        const pageCursor: string | null = cursor;
        const result: PaginationResult<Doc<"tasks">> = await step((db) =>
          db
            .query("tasks")
            .withIndex("by_owner", (q) => q.eq("ownerTokenIdentifier", OWNER))
            .order("desc")
            .paginate({ numItems: 2, cursor: pageCursor }),
        );
        pages.push({ titles: result.page.map((r) => r.title), isDone: result.isDone });
        if (result.isDone) break;
        cursor = result.continueCursor;
      }
      return pages;
    });
  });

  it("patches, replaces and deletes like Convex", async () => {
    await expectDbParity(async (db) => {
      const id = await db.insert("tasks", { ...baseTask, title: "x", position: 1, description: "d" });
      await db.patch(id, { description: undefined, priority: "p1" });
      const patched = await db.get(id);
      await db.patch("tasks", id, { title: "y" });
      await db.replace(id, { ...baseTask, title: "z", position: 9 });
      const replaced = await db.get("tasks", id);
      const otherId = await db.insert("tasks", { ...baseTask, title: "other", position: 2 });
      const rejected = await db.patch(id, { _id: otherId } as never).then(() => "accepted", () => "rejected");
      await db.delete(id);
      return {
        patched: { description: patched?.description ?? null, priority: patched?.priority, title: patched?.title },
        replaced: { title: replaced?.title, position: replaced?.position, priority: replaced?.priority ?? null },
        rejected,
        afterDelete: await db.get(id),
        normalized: db.normalizeId("tasks", id) === id,
        wrongTable: db.normalizeId("goals", id),
      };
    });
  });
});

describe("local runtime guarantees", () => {
  it("rolls back every write when a mutation throws", async () => {
    const runtime = localRuntime();
    const id = await runtime.mutation(api.tasks.addTask, { title: "keep" });
    const before = [...runtime.db.allDocs()].length;
    await expect(
      runtime.mutation(api.tasks.reorderTasks, { date: "2026-12-09", taskIds: [id] }),
    ).rejects.toThrow();
    expect([...runtime.db.allDocs()].length).toBe(before);
    expect((await runtime.query(api.tasks.listTasks, {})).map((task) => task.title)).toEqual(["keep"]);
  });

  it("tells listeners what each commit changed and stays quiet for queries", async () => {
    const runtime = localRuntime();
    const seen: Array<Array<{ table: string; deleted: boolean }>> = [];
    const stop = runtime.subscribe((changes) =>
      seen.push(changes.map(({ table, doc }) => ({ table, deleted: doc === null }))),
    );
    const id = await runtime.mutation(api.tasks.addTask, { title: "one" });
    await runtime.query(api.tasks.listTasks, {});
    stop();
    await runtime.mutation(api.tasks.softDeleteTask, { taskId: id });
    expect(seen).toHaveLength(1);
    expect(seen[0].map((change) => change.table)).toContain("tasks");
  });

  it("rejects functions it cannot run on the device as cloud-only", async () => {
    const runtime = localRuntime();
    await expect(runtime.query(api.users.getAccessState, {})).rejects.toBeInstanceOf(CloudOnlyError);
    await expect(runtime.action(api.syncActions.listGoogleCalendarsAction, {} as never)).rejects.toBeInstanceOf(
      CloudOnlyError,
    );
    expect(runtime.supports(api.tasks.addTask)).toBe(true);
    expect(runtime.supports(api.users.store)).toBe(false);
  });

  it("runs scheduled local functions after the commit and drops server-only ones", async () => {
    const db = newLocalDatabase();
    const timers: Array<() => void> = [];
    const runtime = new LocalRuntime({
      db,
      modules: localModules,
      identity: { tokenIdentifier: OWNER, subject: OWNER, issuer: "local" },
      schedule: (_delay, run) => timers.push(run),
      overrides: {
        "test:schedule": {
          kind: "mutation",
          handler: async (ctx) => {
            await ctx.scheduler!.runAfter(0, api.goalProgress.prepare, {});
            await ctx.scheduler!.runAfter(0, api.users.store, {});
            return null;
          },
        },
      },
    });
    expect(await runtime.mutation(makeFunctionReference<"mutation">("test:schedule"), {})).toBeNull();
    expect(timers).toHaveLength(1);
    timers[0]();
    await runtime.idle();
    expect([...db.committedDocs("goalProgressBackfills")]).toHaveLength(1);
  });

  it("returns null for handlers that return undefined and strips undefined fields", async () => {
    const runtime = new LocalRuntime({
      db: newLocalDatabase(),
      modules: {},
      identity: { tokenIdentifier: OWNER, subject: OWNER, issuer: "local" },
      overrides: {
        "test:shape": { kind: "query", handler: async () => undefined },
        "test:fields": { kind: "query", handler: async () => ({ kept: 1, dropped: undefined }) },
      },
    });
    const ref = (name: string) => makeFunctionReference<"query">(name);
    expect(await runtime.query(ref("test:shape"), {})).toBeNull();
    expect(await runtime.query(ref("test:fields"), {})).toEqual({ kept: 1 });
  });

  it("keeps stored documents isolated from handler mutation", async () => {
    const db = newLocalDatabase();
    const tx = db.begin(true);
    const id = await tx.api.insert("tasks", { ...baseTask, title: "x", position: 1, tags: ["a"] });
    tx.commit();
    const read = db.begin(false);
    const doc = (await read.api.get(id)) as LocalDoc & { tags: string[] };
    doc.tags.push("b");
    expect((db.committed("tasks", id) as LocalDoc & { tags: string[] }).tags).toEqual(["a"]);
    await expect(read.api.insert("tasks", { ...baseTask, title: "y", position: 2 })).rejects.toThrow(/cannot write/);
  });
});
