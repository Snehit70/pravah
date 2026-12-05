import { compareValues, convexToJson, jsonToConvex, type Value } from "convex/values";

/**
 * An in-memory Convex-compatible document database for local mode.
 *
 * It implements the slice of `ctx.db` the Pravah server functions use (get,
 * insert, patch, replace, delete, normalizeId, and indexed queries with
 * filter, order, take, first, unique, collect and paginate), so the real
 * handlers in convex/ run unchanged on the device. Ordering follows Convex:
 * index fields, then _creationTime, then _id, compared with Convex's own
 * `compareValues`.
 */

export type LocalDoc = { _id: string; _creationTime: number } & Record<string, unknown>;
export type DocChange = { table: string; id: string; doc: LocalDoc | null };

/** table -> index name -> indexed fields (without the implicit tail). */
export type IndexCatalog = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;

type SchemaLike = {
  tables: Record<string, { " indexes"(): Array<{ indexDescriptor: string; fields: string[] }> }>;
};

export function indexCatalogFromSchema(schema: SchemaLike): IndexCatalog {
  const catalog = new Map<string, Map<string, readonly string[]>>();
  for (const [table, definition] of Object.entries(schema.tables)) {
    const indexes = new Map<string, readonly string[]>();
    for (const { indexDescriptor, fields } of definition[" indexes"]()) {
      indexes.set(indexDescriptor, fields);
    }
    catalog.set(table, indexes);
  }
  return catalog;
}

const ID_SEPARATOR = "_";

/** Local IDs carry their table: `tasks_<random>`. Table names have no "_". */
export function tableOfLocalId(id: string): string | null {
  const at = id.lastIndexOf(ID_SEPARATOR);
  return at > 0 ? id.slice(0, at) : null;
}

function defaultRandomId() {
  let out = Date.now().toString(36);
  while (out.length < 26) out += Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, "0");
  return out.slice(0, 26);
}

/** Deep copy of a stored value, so handlers never alias stored documents. */
function copy<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value instanceof ArrayBuffer) return value.slice(0) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = copy(inner);
    return out as T;
  }
  return value;
}

/** Drops undefined fields, as Convex does when it stores a document. */
function withoutUndefined(value: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (inner !== undefined) out[key] = copy(inner);
  }
  return out;
}

function fieldValue(doc: LocalDoc, path: string): Value | undefined {
  let current: unknown = doc;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current as Value | undefined;
}

export class LocalDatabase {
  readonly indexes: IndexCatalog;
  private readonly tables = new Map<string, Map<string, LocalDoc>>();
  private readonly randomId: () => string;
  private lastCreationTime = 0;

  constructor(
    indexes: IndexCatalog,
    docs: Iterable<{ table: string; doc: LocalDoc }> = [],
    randomId: () => string = defaultRandomId,
  ) {
    this.indexes = indexes;
    this.randomId = randomId;
    for (const { table, doc } of docs) {
      this.table(table).set(doc._id, doc);
      this.lastCreationTime = Math.max(this.lastCreationTime, doc._creationTime);
    }
  }

  private table(name: string) {
    let table = this.tables.get(name);
    if (!table) {
      table = new Map();
      this.tables.set(name, table);
    }
    return table;
  }

  hasTable(name: string) {
    return this.indexes.has(name);
  }

  committed(table: string, id: string): LocalDoc | null {
    return this.tables.get(table)?.get(id) ?? null;
  }

  committedDocs(table: string): Iterable<LocalDoc> {
    return this.tables.get(table)?.values() ?? [];
  }

  /** Every stored document, for persistence snapshots and the upload. */
  *allDocs(): Iterable<{ table: string; doc: LocalDoc }> {
    for (const [table, docs] of this.tables) {
      for (const doc of docs.values()) yield { table, doc };
    }
  }

  newId(table: string) {
    return `${table}${ID_SEPARATOR}${this.randomId()}`;
  }

  nextCreationTime() {
    const now = Date.now();
    this.lastCreationTime = now <= this.lastCreationTime ? this.lastCreationTime + 0.001 : now;
    return this.lastCreationTime;
  }

  apply(changes: readonly DocChange[]) {
    for (const { table, id, doc } of changes) {
      if (doc) this.table(table).set(id, doc);
      else this.tables.get(table)?.delete(id);
    }
  }

  begin(writable: boolean) {
    return new LocalTransaction(this, writable);
  }
}

type Bound = { field: string; op: "eq" | "gt" | "gte" | "lt" | "lte"; value: Value | undefined };

class IndexRangeBuilder {
  readonly bounds: Bound[] = [];
  eq(field: string, value: Value | undefined) {
    this.bounds.push({ field, op: "eq", value });
    return this;
  }
  gt(field: string, value: Value) {
    this.bounds.push({ field, op: "gt", value });
    return this;
  }
  gte(field: string, value: Value) {
    this.bounds.push({ field, op: "gte", value });
    return this;
  }
  lt(field: string, value: Value) {
    this.bounds.push({ field, op: "lt", value });
    return this;
  }
  lte(field: string, value: Value) {
    this.bounds.push({ field, op: "lte", value });
    return this;
  }
}

function inBound(doc: LocalDoc, bound: Bound) {
  const cmp = compareValues(fieldValue(doc, bound.field), bound.value);
  switch (bound.op) {
    case "eq":
      return cmp === 0;
    case "gt":
      return cmp > 0;
    case "gte":
      return cmp >= 0;
    case "lt":
      return cmp < 0;
    case "lte":
      return cmp <= 0;
  }
}

/** A filter expression: evaluates to a value for one document. */
class Expr {
  readonly evaluate: (doc: LocalDoc) => Value | undefined;
  constructor(evaluate: (doc: LocalDoc) => Value | undefined) {
    this.evaluate = evaluate;
  }
}

type Operand = Expr | Value | undefined;

function evaluate(operand: Operand, doc: LocalDoc) {
  return operand instanceof Expr ? operand.evaluate(doc) : operand;
}

function compareOperands(a: Operand, b: Operand, test: (cmp: number) => boolean) {
  return new Expr((doc) => test(compareValues(evaluate(a, doc), evaluate(b, doc))));
}

function arithmetic(a: Operand, b: Operand, op: (x: number, y: number) => number) {
  return new Expr((doc) => op(evaluate(a, doc) as number, evaluate(b, doc) as number));
}

const filterBuilder = {
  field: (path: string) => new Expr((doc) => fieldValue(doc, path)),
  eq: (a: Operand, b: Operand) => compareOperands(a, b, (cmp) => cmp === 0),
  neq: (a: Operand, b: Operand) => compareOperands(a, b, (cmp) => cmp !== 0),
  lt: (a: Operand, b: Operand) => compareOperands(a, b, (cmp) => cmp < 0),
  lte: (a: Operand, b: Operand) => compareOperands(a, b, (cmp) => cmp <= 0),
  gt: (a: Operand, b: Operand) => compareOperands(a, b, (cmp) => cmp > 0),
  gte: (a: Operand, b: Operand) => compareOperands(a, b, (cmp) => cmp >= 0),
  and: (...exprs: Operand[]) => new Expr((doc) => exprs.every((expr) => evaluate(expr, doc) === true)),
  or: (...exprs: Operand[]) => new Expr((doc) => exprs.some((expr) => evaluate(expr, doc) === true)),
  not: (expr: Operand) => new Expr((doc) => evaluate(expr, doc) !== true),
  add: (a: Operand, b: Operand) => arithmetic(a, b, (x, y) => x + y),
  sub: (a: Operand, b: Operand) => arithmetic(a, b, (x, y) => x - y),
  mul: (a: Operand, b: Operand) => arithmetic(a, b, (x, y) => x * y),
  div: (a: Operand, b: Operand) => arithmetic(a, b, (x, y) => x / y),
  mod: (a: Operand, b: Operand) => arithmetic(a, b, (x, y) => x % y),
  neg: (a: Operand) => new Expr((doc) => -(evaluate(a, doc) as number)),
};

type QueryPlan = {
  table: string;
  sortFields: readonly string[];
  bounds: readonly Bound[];
  order: "asc" | "desc";
  filters: readonly Expr[];
};

const END_CURSOR = "_end_cursor";

function encodeCursor(keys: Array<Value | undefined>) {
  return JSON.stringify(keys.map((key) => (key === undefined ? null : convexToJson(key))));
}

function decodeCursor(cursor: string): Array<Value | undefined> {
  return (JSON.parse(cursor) as unknown[]).map((key) =>
    key === null ? undefined : jsonToConvex(key as Parameters<typeof jsonToConvex>[0]),
  );
}

export class LocalQuery {
  private readonly tx: LocalTransaction;
  private readonly plan: QueryPlan;

  constructor(tx: LocalTransaction, plan: QueryPlan) {
    this.tx = tx;
    this.plan = plan;
  }

  private with(changes: Partial<QueryPlan>) {
    return new LocalQuery(this.tx, { ...this.plan, ...changes });
  }

  fullTableScan() {
    return this;
  }

  withIndex(name: string, range?: (q: IndexRangeBuilder) => IndexRangeBuilder) {
    let fields: readonly string[];
    if (name === "by_creation_time") fields = ["_creationTime"];
    else if (name === "by_id") fields = ["_id"];
    else {
      const indexed = this.tx.db.indexes.get(this.plan.table)?.get(name);
      if (!indexed) throw new Error(`Index ${this.plan.table}.${name} is not in the schema`);
      fields = indexed;
    }
    const builder = new IndexRangeBuilder();
    range?.(builder);
    return this.with({ sortFields: [...fields, "_creationTime", "_id"], bounds: builder.bounds });
  }

  withSearchIndex(): never {
    throw new Error("Search indexes are not available in local mode");
  }

  order(order: "asc" | "desc") {
    return this.with({ order });
  }

  filter(predicate: (q: typeof filterBuilder) => Operand) {
    const expr = predicate(filterBuilder);
    return this.with({ filters: [...this.plan.filters, expr instanceof Expr ? expr : new Expr(() => expr)] });
  }

  private sortKey(doc: LocalDoc) {
    return this.plan.sortFields.map((field) => fieldValue(doc, field));
  }

  private compareKeys(a: Array<Value | undefined>, b: Array<Value | undefined>) {
    for (let i = 0; i < a.length; i += 1) {
      const cmp = compareValues(a[i], b[i]);
      if (cmp !== 0) return this.plan.order === "asc" ? cmp : -cmp;
    }
    return 0;
  }

  /** Rows in index order that satisfy the index range, before filters. */
  private rangeRows() {
    const rows = this.tx
      .scan(this.plan.table)
      .filter((doc) => this.plan.bounds.every((bound) => inBound(doc, bound)));
    rows.sort((a, b) => this.compareKeys(this.sortKey(a), this.sortKey(b)));
    return rows;
  }

  private matches(doc: LocalDoc) {
    return this.plan.filters.every((expr) => expr.evaluate(doc) === true);
  }

  async collect() {
    return this.rangeRows().filter((doc) => this.matches(doc)).map(copy);
  }

  async take(n: number) {
    const out: LocalDoc[] = [];
    for (const doc of this.rangeRows()) {
      if (out.length >= n) break;
      if (this.matches(doc)) out.push(copy(doc));
    }
    return out;
  }

  async first() {
    return (await this.take(1))[0] ?? null;
  }

  async unique() {
    const rows = await this.take(2);
    if (rows.length > 1) {
      throw new Error(`unique() query returned more than one result from table ${this.plan.table}`);
    }
    return rows[0] ?? null;
  }

  async paginate(options: { numItems: number; cursor: string | null; maximumRowsRead?: number }) {
    const after = options.cursor && options.cursor !== END_CURSOR ? decodeCursor(options.cursor) : null;
    if (options.cursor === END_CURSOR) {
      return { page: [], isDone: true, continueCursor: END_CURSOR, splitCursor: null, pageStatus: null };
    }
    const page: LocalDoc[] = [];
    const rows = this.rangeRows();
    let index = 0;
    if (after) {
      while (index < rows.length && this.compareKeys(this.sortKey(rows[index]), after) <= 0) index += 1;
    }
    let lastKey: Array<Value | undefined> | null = null;
    let rowsRead = 0;
    let hitReadLimit = false;
    for (; index < rows.length && page.length < options.numItems; index += 1) {
      lastKey = this.sortKey(rows[index]);
      rowsRead += 1;
      if (this.matches(rows[index])) page.push(copy(rows[index]));
      if (options.maximumRowsRead && rowsRead >= options.maximumRowsRead) {
        // Convex ends the page here and reports more to read, even when
        // this was the last row.
        hitReadLimit = true;
        index += 1;
        break;
      }
    }
    const isDone = !hitReadLimit && index >= rows.length;
    return {
      page,
      isDone,
      continueCursor: isDone || !lastKey ? END_CURSOR : encodeCursor(lastKey),
      splitCursor: null,
      pageStatus: null,
    };
  }

  async *[Symbol.asyncIterator]() {
    for (const doc of this.rangeRows()) {
      if (this.matches(doc)) yield copy(doc);
    }
  }
}

/**
 * One function execution. Writes stay in an overlay until `commit`, so a
 * handler that throws leaves the database untouched, as a Convex mutation does.
 */
export class LocalTransaction {
  readonly db: LocalDatabase;
  private readonly writable: boolean;
  private readonly writes = new Map<string, DocChange>();
  /** Tables this transaction read, so subscribers re-run only when they change. */
  readonly readTables = new Set<string>();

  constructor(db: LocalDatabase, writable: boolean) {
    this.db = db;
    this.writable = writable;
  }

  private read(table: string, id: string): LocalDoc | null {
    this.readTables.add(table);
    const write = this.writes.get(id);
    if (write) return write.doc;
    return this.db.committed(table, id);
  }

  scan(table: string): LocalDoc[] {
    this.readTables.add(table);
    const rows: LocalDoc[] = [];
    for (const doc of this.db.committedDocs(table)) {
      if (!this.writes.has(doc._id)) rows.push(doc);
    }
    for (const write of this.writes.values()) {
      if (write.table === table && write.doc) rows.push(write.doc);
    }
    return rows;
  }

  private assertWritable() {
    if (!this.writable) throw new Error("Queries cannot write to the database");
  }

  /** Accepts both `(id)` and `(table, id)`, like ctx.db. */
  private resolve(args: unknown[]): { table: string; id: string; rest: unknown[] } {
    if (args.length >= 2 && typeof args[1] === "string" && this.db.hasTable(String(args[0]))) {
      return { table: String(args[0]), id: args[1], rest: args.slice(2) };
    }
    const id = String(args[0]);
    const table = tableOfLocalId(id);
    if (!table || !this.db.hasTable(table)) throw new Error(`Invalid ID: ${id}`);
    return { table, id, rest: args.slice(1) };
  }

  private requireDoc(table: string, id: string) {
    const doc = this.read(table, id);
    if (!doc) throw new Error(`Delete on nonexistent document ID ${id}`);
    return doc;
  }

  private assertSystemFields(value: Record<string, unknown>, doc: LocalDoc) {
    if (value._id !== undefined && value._id !== doc._id) {
      throw new Error("Cannot change a document's _id");
    }
    if (value._creationTime !== undefined && value._creationTime !== doc._creationTime) {
      throw new Error("Cannot change a document's _creationTime");
    }
  }

  readonly api = {
    get: async (...args: unknown[]) => {
      const { table, id } = this.resolve(args);
      const doc = this.read(table, id);
      return doc ? copy(doc) : null;
    },
    query: (table: string) => {
      if (!this.db.hasTable(table)) throw new Error(`Table ${table} is not in the schema`);
      return new LocalQuery(this, {
        table,
        sortFields: ["_creationTime", "_id"],
        bounds: [],
        order: "asc",
        filters: [],
      });
    },
    normalizeId: (table: string, id: string) => (tableOfLocalId(id) === table ? id : null),
    insert: async (table: string, value: Record<string, unknown>) => {
      this.assertWritable();
      if (!this.db.hasTable(table)) throw new Error(`Table ${table} is not in the schema`);
      const id = this.db.newId(table);
      const doc = { ...withoutUndefined(value), _id: id, _creationTime: this.db.nextCreationTime() } as LocalDoc;
      this.writes.set(id, { table, id, doc });
      return id;
    },
    patch: async (...args: unknown[]) => {
      this.assertWritable();
      const { table, id, rest } = this.resolve(args);
      const value = (rest[0] ?? {}) as Record<string, unknown>;
      const current = this.requireDoc(table, id);
      this.assertSystemFields(value, current);
      const next: Record<string, unknown> = { ...current };
      for (const [key, inner] of Object.entries(value)) {
        if (key === "_id" || key === "_creationTime") continue;
        if (inner === undefined) delete next[key];
        else next[key] = copy(inner);
      }
      this.writes.set(id, { table, id, doc: next as LocalDoc });
    },
    replace: async (...args: unknown[]) => {
      this.assertWritable();
      const { table, id, rest } = this.resolve(args);
      const value = (rest[0] ?? {}) as Record<string, unknown>;
      const current = this.requireDoc(table, id);
      this.assertSystemFields(value, current);
      const fields = withoutUndefined(value);
      delete fields._id;
      delete fields._creationTime;
      const doc = { ...fields, _id: id, _creationTime: current._creationTime } as LocalDoc;
      this.writes.set(id, { table, id, doc });
    },
    delete: async (...args: unknown[]) => {
      this.assertWritable();
      const { table, id } = this.resolve(args);
      this.requireDoc(table, id);
      this.writes.set(id, { table, id, doc: null });
    },
    system: {
      get: async () => {
        throw new Error("System tables are not available in local mode");
      },
      query: () => {
        throw new Error("System tables are not available in local mode");
      },
      normalizeId: () => null,
    },
  };

  /** What committing would change. Inserting then deleting a document is no change. */
  changes(): DocChange[] {
    return [...this.writes.values()].filter(
      ({ table, id, doc }) => doc !== null || this.db.committed(table, id) !== null,
    );
  }

  /** Applies the overlay and returns what changed. */
  commit(): DocChange[] {
    const changes = this.changes();
    this.db.apply(changes);
    this.writes.clear();
    return changes;
  }
}
