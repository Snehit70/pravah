import { vi } from "vitest";

export type StoredDoc = Record<string, unknown> & { _id: string };

export function createMemoryDb() {
  const tables = new Map<string, StoredDoc[]>();
  let sequence = 0;

  const rows = (table: string) => {
    const existing = tables.get(table) ?? [];
    tables.set(table, existing);
    return existing;
  };

  return {
    rows,
    seed(table: string, doc: StoredDoc) {
      rows(table).push(doc);
      return doc;
    },
    insert: vi.fn(async (table: string, value: Record<string, unknown>) => {
      const id = `${table}-${++sequence}`;
      rows(table).push({ _id: id, ...value });
      return id;
    }),
    get: vi.fn(async (id: string) => {
      for (const tableRows of tables.values()) {
        const found = tableRows.find((row) => row._id === id);
        if (found) return found;
      }
      return null;
    }),
    patch: vi.fn(async (id: string, value: Record<string, unknown>) => {
      for (const tableRows of tables.values()) {
        const found = tableRows.find((row) => row._id === id);
        if (found) Object.assign(found, value);
      }
    }),
    query: vi.fn((table: string) => ({
      collect: vi.fn(async () => rows(table)),
      withIndex: vi.fn((_index: string, build: (q: unknown) => unknown) => {
        const checks: Array<(row: StoredDoc) => boolean> = [];
        const q = {
          eq(f: string, v: unknown) { checks.push((r) => r[f] === v); return q; },
          gte(f: string, v: string | number) { checks.push((r) => r[f] !== undefined && (r[f] as string | number) >= v); return q; },
          lte(f: string, v: string | number) { checks.push((r) => r[f] !== undefined && (r[f] as string | number) <= v); return q; },
          gt(f: string, v: string | number) { checks.push((r) => r[f] !== undefined && (r[f] as string | number) > v); return q; },
          lt(f: string, v: string | number) { checks.push((r) => r[f] !== undefined && (r[f] as string | number) < v); return q; },
        };
        build(q);
        const matching = () => rows(table).filter((row) => checks.every((fn) => fn(row)));
        return {
          collect: vi.fn(async () => matching()),
          first: vi.fn(async () => matching()[0] ?? null),
          order: vi.fn((dir?: string) => ({
            first: vi.fn(async () => {
              const sorted = [...matching()].sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
              return (dir === "desc" ? sorted.at(-1) : sorted[0]) ?? null;
            }),
          })),
        };
      }),
    })),
  };
}

export function createAuthedCtx(db: unknown, owner = "user-1") {
  return {
    db,
    auth: { getUserIdentity: vi.fn(async () => ({ tokenIdentifier: owner })) },
    scheduler: { runAfter: vi.fn(async () => undefined) },
  };
}

export function callHandler<TResult = unknown>(
  fn: unknown,
  ctx: unknown,
  args: Record<string, unknown> = {},
): Promise<TResult> {
  return (fn as { _handler: (c: unknown, a: Record<string, unknown>) => Promise<TResult> })._handler(ctx, args);
}
