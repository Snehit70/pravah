import { getFunctionName, type FunctionReference } from "convex/server";
import { convexToJson, jsonToConvex, type Value } from "convex/values";
import type { DocChange, LocalDatabase, LocalTransaction } from "./localDatabase";

/**
 * Runs Pravah's real Convex functions on the device.
 *
 * The functions in convex/ are registered with `query`, `mutation` and
 * `action`, and each registration keeps its handler as `_handler`. The runtime
 * looks a function reference up by name ("tasks:addTask"), builds a ctx backed
 * by the local database and calls that handler, so local mode runs the same
 * code the server does: validation, ordering rules, triggers and all.
 *
 * Guarantees it keeps from Convex:
 * - Mutations run one at a time and commit atomically. A handler that throws
 *   leaves no writes behind.
 * - Queries read a consistent state: they queue behind running mutations.
 * - Scheduled functions run after the scheduling mutation commits, in their
 *   own transaction.
 * - Arguments and results cross the boundary as Convex values, so `undefined`
 *   fields disappear and an `undefined` result reaches the caller as `null`.
 */

export type FunctionKind = "query" | "mutation" | "action";

type Handler = (ctx: never, args: never) => unknown;

type RegisteredFunction = {
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  _handler: Handler;
};

/** Convex modules by path, as `import * as tasks from "convex/tasks"`. */
export type LocalModules = Record<string, Record<string, unknown>>;

/**
 * A device-side replacement for a function whose server version cannot run
 * here (network providers, Node-only code). It gets the same ctx a registered
 * handler of that kind would.
 */
export type LocalOverride = {
  kind: FunctionKind;
  handler: (ctx: LocalFunctionCtx, args: Record<string, Value>) => unknown;
};

export type LocalIdentity = {
  tokenIdentifier: string;
  subject: string;
  issuer: string;
  name?: string;
  email?: string;
};

export type LocalFunctionCtx = {
  db?: LocalTransaction["api"];
  auth: { getUserIdentity(): Promise<LocalIdentity> };
  scheduler?: LocalScheduler;
  runQuery(ref: FunctionReference<"query", "public" | "internal">, args?: Record<string, Value>): Promise<unknown>;
  runMutation?(ref: FunctionReference<"mutation", "public" | "internal">, args?: Record<string, Value>): Promise<unknown>;
  runAction?(ref: FunctionReference<"action", "public" | "internal">, args?: Record<string, Value>): Promise<unknown>;
  storage: { [key: string]: () => never };
};

type ScheduledCall = { id: string; name: string; delayMs: number; args: Record<string, Value> };

type LocalScheduler = {
  runAfter(delayMs: number, ref: FunctionReference<FunctionKind, "public" | "internal">, args?: Record<string, Value>): Promise<string>;
  runAt(timestamp: number | Date, ref: FunctionReference<FunctionKind, "public" | "internal">, args?: Record<string, Value>): Promise<string>;
  cancel(id: string): Promise<void>;
};

/** Thrown for functions that only exist in the cloud. Screens show "Sync to unlock". */
export class CloudOnlyError extends Error {
  readonly functionName: string;
  constructor(functionName: string) {
    super(`${functionName} needs cloud sync`);
    this.name = "CloudOnlyError";
    this.functionName = functionName;
  }
}

export type CommitListener = (changes: readonly DocChange[]) => void;

export type LocalRuntimeOptions = {
  db: LocalDatabase;
  modules: LocalModules;
  identity: LocalIdentity;
  overrides?: Record<string, LocalOverride>;
  /**
   * Writes a commit's changes to durable storage before they reach memory.
   * If it throws, the mutation fails and nothing changes.
   */
  persist?: (changes: readonly DocChange[]) => void;
  /** Starts a scheduled call. Tests pass a manual scheduler. */
  schedule?: (delayMs: number, run: () => void) => void;
  onScheduledError?: (name: string, error: unknown) => void;
};

function toConvex<T>(value: T): T {
  if (value === undefined) return null as T;
  return jsonToConvex(convexToJson(value as Value)) as T;
}

function normalizeArgs(args: unknown): Record<string, Value> {
  return toConvex((args ?? {}) as Record<string, Value>);
}

function kindOf(fn: RegisteredFunction): FunctionKind | null {
  if (fn.isQuery) return "query";
  if (fn.isMutation) return "mutation";
  if (fn.isAction) return "action";
  return null;
}

const storageUnavailable = new Proxy(
  {},
  {
    get: (_target, key) => () => {
      throw new Error(`ctx.storage.${String(key)} is not available in local mode`);
    },
  },
) as LocalFunctionCtx["storage"];

export class LocalRuntime {
  private readonly listeners = new Set<CommitListener>();
  private queue: Promise<unknown> = Promise.resolve();
  private scheduledSeq = 0;
  private readonly cancelled = new Set<string>();
  private readonly options: LocalRuntimeOptions;

  constructor(options: LocalRuntimeOptions) {
    this.options = options;
  }

  get db() {
    return this.options.db;
  }

  subscribe(listener: CommitListener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** True when the function runs on the device rather than needing the cloud. */
  supports(ref: FunctionReference<FunctionKind, "public" | "internal">) {
    return this.lookup(getFunctionName(ref)) !== null;
  }

  query<Ref extends FunctionReference<"query", "public" | "internal">>(
    ref: Ref,
    args?: Ref["_args"],
  ): Promise<Ref["_returnType"]> {
    return this.call("query", getFunctionName(ref), normalizeArgs(args)) as Promise<Ref["_returnType"]>;
  }

  mutation<Ref extends FunctionReference<"mutation", "public" | "internal">>(
    ref: Ref,
    args?: Ref["_args"],
  ): Promise<Ref["_returnType"]> {
    return this.call("mutation", getFunctionName(ref), normalizeArgs(args)) as Promise<Ref["_returnType"]>;
  }

  action<Ref extends FunctionReference<"action", "public" | "internal">>(
    ref: Ref,
    args?: Ref["_args"],
  ): Promise<Ref["_returnType"]> {
    return this.call("action", getFunctionName(ref), normalizeArgs(args)) as Promise<Ref["_returnType"]>;
  }

  /**
   * Runs a query and reports the tables it read, including when it throws,
   * so a subscriber knows which commits can change its answer.
   */
  observeQuery(
    name: string,
    args: Record<string, Value>,
  ): Promise<{ ok: true; value: unknown; tables: ReadonlySet<string> } | { ok: false; error: unknown; tables: ReadonlySet<string> }> {
    let found: ReturnType<LocalRuntime["resolve"]>;
    try {
      found = this.resolve("query", name);
    } catch (error) {
      return Promise.resolve({ ok: false, error, tables: new Set<string>() });
    }
    return this.enqueue(async () => {
      const tx = this.options.db.begin(false);
      try {
        const value = await this.invoke(found.handler, this.transactionCtx(tx, "query", []), normalizeArgs(args));
        return { ok: true as const, value, tables: tx.readTables };
      } catch (error) {
        return { ok: false as const, error, tables: tx.readTables };
      }
    });
  }

  /** Resolves once every queued query and mutation has finished. */
  async idle() {
    let current: Promise<unknown>;
    do {
      current = this.queue;
      await current.catch(() => undefined);
    } while (current !== this.queue);
  }

  private lookup(name: string): { kind: FunctionKind; handler: Handler; override: boolean } | null {
    const override = this.options.overrides?.[name];
    if (override) return { kind: override.kind, handler: override.handler as Handler, override: true };
    const [modulePath, exportName = "default"] = name.split(":");
    const fn = this.options.modules[modulePath]?.[exportName] as RegisteredFunction | undefined;
    if (!fn || typeof fn._handler !== "function") return null;
    const kind = kindOf(fn);
    return kind ? { kind, handler: fn._handler, override: false } : null;
  }

  private resolve(expected: FunctionKind, name: string) {
    const found = this.lookup(name);
    if (!found) throw new CloudOnlyError(name);
    if (found.kind !== expected) {
      throw new Error(`${name} is a ${found.kind}, not a ${expected}`);
    }
    return found;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private call(kind: FunctionKind, name: string, args: Record<string, Value>): Promise<unknown> {
    let found: ReturnType<LocalRuntime["resolve"]>;
    try {
      found = this.resolve(kind, name);
    } catch (error) {
      return Promise.reject(error);
    }
    if (kind === "action") return this.runAction(found.handler, args);
    return this.enqueue(() => this.runTransaction(kind, found.handler, args));
  }

  private auth = {
    getUserIdentity: async () => ({ ...this.options.identity }),
  };

  private async runTransaction(kind: "query" | "mutation", handler: Handler, args: Record<string, Value>) {
    const tx = this.options.db.begin(kind === "mutation");
    const scheduled: ScheduledCall[] = [];
    const result = await this.invoke(handler, this.transactionCtx(tx, kind, scheduled), args);
    if (kind === "query") return result;

    const changes = tx.changes();
    if (changes.length > 0) this.options.persist?.(changes);
    tx.commit();
    if (changes.length > 0) {
      for (const listener of this.listeners) {
        try {
          listener(changes);
        } catch (error) {
          // The commit stands; a broken subscriber must not fail the caller.
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    }
    for (const call of scheduled) this.startScheduled(call);
    return result;
  }

  private async invoke(handler: Handler, ctx: LocalFunctionCtx, args: Record<string, Value>) {
    const result = await (handler as (ctx: LocalFunctionCtx, args: Record<string, Value>) => unknown)(ctx, args);
    return toConvex(result);
  }

  private transactionCtx(tx: LocalTransaction, kind: "query" | "mutation", scheduled: ScheduledCall[]): LocalFunctionCtx {
    // Nested calls share the caller's transaction, as they do in Convex.
    const nested = (expected: "query" | "mutation") => async (ref: FunctionReference<FunctionKind, "public" | "internal">, args?: Record<string, Value>) => {
      if (expected === "mutation" && kind === "query") throw new Error("Queries cannot run mutations");
      const found = this.resolve(expected, getFunctionName(ref));
      return this.invoke(found.handler, this.transactionCtx(tx, expected, scheduled), normalizeArgs(args));
    };
    const ctx: LocalFunctionCtx = {
      db: tx.api,
      auth: this.auth,
      storage: storageUnavailable,
      runQuery: nested("query"),
    };
    if (kind === "mutation") {
      ctx.runMutation = nested("mutation");
      ctx.scheduler = this.scheduler((call) => scheduled.push(call));
    }
    return ctx;
  }

  private async runAction(handler: Handler, args: Record<string, Value>) {
    const ctx: LocalFunctionCtx = {
      auth: this.auth,
      storage: storageUnavailable,
      runQuery: (ref, inner) => this.call("query", getFunctionName(ref), normalizeArgs(inner)),
      runMutation: (ref, inner) => this.call("mutation", getFunctionName(ref), normalizeArgs(inner)),
      runAction: (ref, inner) => this.call("action", getFunctionName(ref), normalizeArgs(inner)),
      scheduler: this.scheduler((call) => this.startScheduled(call)),
    };
    return this.invoke(handler, ctx, args);
  }

  private scheduler(push: (call: ScheduledCall) => void): LocalScheduler {
    const add = async (delayMs: number, ref: FunctionReference<FunctionKind, "public" | "internal">, args?: Record<string, Value>) => {
      const id = `_scheduled_functions_local${(this.scheduledSeq += 1)}`;
      push({ id, name: getFunctionName(ref), delayMs: Math.max(0, delayMs), args: normalizeArgs(args) });
      return id;
    };
    return {
      runAfter: add,
      runAt: (timestamp, ref, args) => add(new Date(timestamp).getTime() - Date.now(), ref, args),
      cancel: async (id) => {
        this.cancelled.add(id);
      },
    };
  }

  /**
   * Server-only follow-ups (image provider cleanup, cloud backfills) have no
   * local version, so they are dropped rather than failing the caller.
   */
  private startScheduled(call: ScheduledCall) {
    const found = this.lookup(call.name);
    if (!found) return;
    const run = () => {
      if (this.cancelled.delete(call.id)) return;
      this.call(found.kind, call.name, call.args).catch((error: unknown) => {
        this.options.onScheduledError?.(call.name, error);
      });
    };
    if (this.options.schedule) this.options.schedule(call.delayMs, run);
    else setTimeout(run, call.delayMs);
  }
}
