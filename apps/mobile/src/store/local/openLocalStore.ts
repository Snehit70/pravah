import { internal } from "../../../../../convex/_generated/api";
import schema from "../../../../../convex/schema";
import { describeErrorForDiagnostics, mobileLogger } from "../../lib/logger";
import type { PravahStore } from "../types";
import { indexCatalogFromSchema, LocalDatabase } from "./localDatabase";
import { localImageOverrides } from "./localImageOverrides";
import { localModules } from "./localModules";
import { LocalRuntime } from "./localRuntime";
import { createLocalStore } from "./localStore";
import { openSqlitePersistence, type LocalPersistence } from "./sqlitePersistence";

export type OpenedLocalStore = {
  store: PravahStore;
  /** `local|<deviceId>`: the owner of every document in this workspace. */
  ownerId: string;
  runtime: LocalRuntime;
  close(): Promise<void>;
};

/** The owner every local document belongs to, until an upload rewrites it. */
export function localTokenIdentifier(deviceId: string) {
  return `local|${deviceId}`;
}

export type OpenLocalStoreOptions = {
  /** Tests pass in-memory persistence. */
  openPersistence?: () => Promise<LocalPersistence>;
};

/**
 * Opens the device's workspace: loads every stored document into memory,
 * wires each commit to SQLite, and runs the server's cancelled-task purge
 * (a cron in the cloud) once per open. App code opens it through
 * `openLocalWorkspace`, which keeps one per JS runtime.
 */
export async function openLocalStore(options: OpenLocalStoreOptions = {}): Promise<OpenedLocalStore> {
  const persistence = await (options.openPersistence ?? openSqlitePersistence)();
  const db = new LocalDatabase(indexCatalogFromSchema(schema), persistence.initialDocs);
  const tokenIdentifier = localTokenIdentifier(persistence.deviceId);
  const runtime = new LocalRuntime({
    db,
    modules: localModules,
    overrides: localImageOverrides,
    identity: { tokenIdentifier, subject: persistence.deviceId, issuer: "local" },
    persist: (changes) => persistence.write(changes),
    onScheduledError: (name, error) => mobileLogger.warn("local.scheduled_failed", { name, ...describeErrorForDiagnostics(error) }),
  });

  try {
    await runtime.mutation(internal.tasks.purgeExpiredCancelledTasks, {});
  } catch (error) {
    // Stale cancelled tasks are harmless; never block opening on the purge.
    mobileLogger.warn("local.purge_failed", describeErrorForDiagnostics(error));
  }

  const local = createLocalStore(runtime);
  return {
    store: local,
    ownerId: tokenIdentifier,
    runtime,
    async close() {
      local.dispose();
      await runtime.idle();
      await persistence.close();
    },
  };
}
