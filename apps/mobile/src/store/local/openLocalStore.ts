import { internal } from "../../../../../convex/_generated/api";
import { setGoogleAccessTokenSource } from "../../../../../convex/googleAccounts";
import schema from "../../../../../convex/schema";
import { describeErrorForDiagnostics, mobileLogger } from "../../lib/logger";
import type { PravahStore } from "../types";
import { indexCatalogFromSchema, LocalDatabase } from "./localDatabase";
import { localGoogleOverrides, type LocalGoogleDevice } from "./localGoogleOverrides";
import { localImageOverrides } from "./localImageOverrides";
import { localModules } from "./localModules";
import { localUploadOverrides } from "./localUploadOverrides";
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
  /** The phone's Google sign-in. Tests pass a fake. */
  google?: LocalGoogleDevice;
};

/** Before any account is linked, and in tests that never touch Google. */
const NO_GOOGLE: LocalGoogleDevice = {
  accessToken: () => Promise.reject(new Error("Google is not available on this device")),
  forget: async () => undefined,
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
  const google = options.google ?? NO_GOOGLE;
  // The Gmail and Calendar functions ask this for tokens instead of a stored
  // refresh token. One workspace is open per runtime, so one source.
  setGoogleAccessTokenSource((account) => google.accessToken(account));
  const runtime = new LocalRuntime({
    db,
    modules: localModules,
    overrides: { ...localImageOverrides, ...localGoogleOverrides(google), ...localUploadOverrides },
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
      setGoogleAccessTokenSource(null);
      await persistence.close();
    },
  };
}
