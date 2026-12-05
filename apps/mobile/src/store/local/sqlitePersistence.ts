import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { convexToJson, jsonToConvex, type JSONValue, type Value } from "convex/values";
import type { DocChange, LocalDoc } from "./localDatabase";

/**
 * Durable storage for local mode: one SQLite file holding every document as
 * Convex JSON. The schema-free layout means new fields need no migration.
 *
 * `PRAGMA user_version` records the layout. A bundle that finds a newer
 * layout than it knows (an OTA rollback onto data written by a later bundle)
 * refuses to open it rather than guess, so nothing is overwritten.
 */

export const LOCAL_DATABASE_NAME = "pravah-local.db";
const LAYOUT_VERSION = 1;

export class LocalDataTooNewError extends Error {
  readonly found: number;
  constructor(found: number) {
    super(`Local data uses layout ${found}; this version of Pravah reads up to ${LAYOUT_VERSION}. Update the app.`);
    this.name = "LocalDataTooNewError";
    this.found = found;
  }
}

export type LocalPersistence = {
  /**
   * This install's local owner id, created with the database. Every local
   * document's ownerTokenIdentifier is `local|<deviceId>`.
   */
  readonly deviceId: string;
  /** Documents stored when the database opened. */
  readonly initialDocs: ReadonlyArray<{ table: string; doc: LocalDoc }>;
  /** Writes one commit in a single SQLite transaction. Throws on failure. */
  write(changes: readonly DocChange[]): void;
  close(): Promise<void>;
};

type Row = { table_name: string; body: string };

function newDeviceId() {
  let out = "";
  while (out.length < 24) out += Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, "0");
  return out;
}

async function readDeviceId(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM meta WHERE key = 'device_id'");
  if (row) return row.value;
  const id = newDeviceId();
  await db.runAsync("INSERT INTO meta (key, value) VALUES ('device_id', ?)", id);
  return id;
}

async function migrate(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  const version = row?.user_version ?? 0;
  if (version > LAYOUT_VERSION) throw new LocalDataTooNewError(version);
  if (version < 1) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY NOT NULL,
        table_name TEXT NOT NULL,
        body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS documents_by_table ON documents (table_name);
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
      PRAGMA user_version = 1;
    `);
  }
}

export async function openSqlitePersistence(name = LOCAL_DATABASE_NAME): Promise<LocalPersistence> {
  const db = await openDatabaseAsync(name);
  await db.execAsync("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  await migrate(db);
  const deviceId = await readDeviceId(db);
  const rows = await db.getAllAsync<Row>("SELECT table_name, body FROM documents");
  const initialDocs = rows.map((row) => ({
    table: row.table_name,
    doc: jsonToConvex(JSON.parse(row.body) as JSONValue) as LocalDoc,
  }));

  return {
    deviceId,
    initialDocs,
    write(changes) {
      db.withTransactionSync(() => {
        for (const { table, id, doc } of changes) {
          if (doc) {
            db.runSync(
              "INSERT OR REPLACE INTO documents (id, table_name, body) VALUES (?, ?, ?)",
              id,
              table,
              JSON.stringify(convexToJson(doc as unknown as Value)),
            );
          } else {
            db.runSync("DELETE FROM documents WHERE id = ?", id);
          }
        }
      });
    },
    close: () => db.closeAsync(),
  };
}
