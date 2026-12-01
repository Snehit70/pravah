import { convexToJson, jsonToConvex, type JSONValue, type Value } from "convex/values";
import type { LocalRuntime } from "./localRuntime";

/**
 * Live query results for local mode, shared by every component that asks for
 * the same function and arguments.
 *
 * Each entry remembers which tables its last run read. After a commit, only
 * entries that read a changed table run again. A result whose JSON matches
 * the previous one keeps the previous object, so unchanged screens do not
 * re-render.
 */

export type QueryState = { value: unknown } | { error: unknown };

type Entry = {
  name: string;
  argsJson: string;
  state: QueryState | undefined;
  stateJson: string | undefined;
  tables: ReadonlySet<string>;
  listeners: Set<() => void>;
  generation: number;
  /** A commit touched this entry's tables while nobody watched it. */
  stale: boolean;
  evictTimer: ReturnType<typeof setTimeout> | null;
};

/** How long an unwatched result stays cached, to survive quick remounts. */
const EVICT_AFTER_MS = 5_000;

export function queryKey(name: string, argsJson: string) {
  return `${name}|${argsJson}`;
}

export function encodeArgs(args: Record<string, unknown> | undefined) {
  return JSON.stringify(convexToJson((args ?? {}) as Value));
}

export class LocalQueryCache {
  private readonly runtime: LocalRuntime;
  private readonly entries = new Map<string, Entry>();
  private readonly stopListening: () => void;

  constructor(runtime: LocalRuntime) {
    this.runtime = runtime;
    this.stopListening = runtime.subscribe((changes) => {
      const tables = new Set(changes.map((change) => change.table));
      for (const entry of this.entries.values()) {
        if (![...entry.tables].some((table) => tables.has(table))) continue;
        if (entry.listeners.size === 0) entry.stale = true;
        else this.run(entry);
      }
    });
  }

  /** Starts (or joins) a live query. Returns the unsubscribe function. */
  watch(name: string, argsJson: string, listener: () => void) {
    const key = queryKey(name, argsJson);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        name,
        argsJson,
        state: undefined,
        stateJson: undefined,
        tables: new Set(),
        listeners: new Set(),
        generation: 0,
        stale: false,
        evictTimer: null,
      };
      this.entries.set(key, entry);
      this.run(entry);
    } else {
      if (entry.evictTimer) {
        clearTimeout(entry.evictTimer);
        entry.evictTimer = null;
      }
      if (entry.stale) this.run(entry);
    }
    entry.listeners.add(listener);
    const current = entry;
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size > 0 || current.evictTimer) return;
      current.evictTimer = setTimeout(() => {
        if (current.listeners.size === 0 && this.entries.get(key) === current) this.entries.delete(key);
      }, EVICT_AFTER_MS);
    };
  }

  snapshot(name: string, argsJson: string): QueryState | undefined {
    return this.entries.get(queryKey(name, argsJson))?.state;
  }

  dispose() {
    this.stopListening();
    for (const entry of this.entries.values()) {
      if (entry.evictTimer) clearTimeout(entry.evictTimer);
    }
    this.entries.clear();
  }

  private run(entry: Entry) {
    entry.stale = false;
    entry.generation += 1;
    const generation = entry.generation;
    const args = jsonToConvex(JSON.parse(entry.argsJson) as JSONValue) as Record<string, Value>;
    void this.runtime.observeQuery(entry.name, args).then((outcome) => {
      // A newer run started after this one; its answer wins.
      if (entry.generation !== generation) return;
      entry.tables = outcome.tables;
      const next: QueryState = outcome.ok ? { value: outcome.value } : { error: outcome.error };
      const nextJson = outcome.ok ? JSON.stringify(convexToJson(outcome.value as Value)) : undefined;
      if (nextJson !== undefined && nextJson === entry.stateJson) return;
      entry.state = next;
      entry.stateJson = nextJson;
      for (const listener of [...entry.listeners]) listener();
    });
  }
}
