import { deleteDatabaseAsync } from "expo-sqlite";
import { describeErrorForDiagnostics, mobileLogger } from "../../lib/logger";
import type { OpenedLocalStore } from "./openLocalStore";
import { LOCAL_DATABASE_NAME } from "./sqlitePersistence";

/**
 * The one open local workspace in this JS runtime.
 *
 * The app and the home-screen widget's headless task can run in the same
 * runtime, so both go through here: two LocalRuntimes over one SQLite file
 * would each hold their own copy of the data and overwrite each other.
 */

let opening: Promise<OpenedLocalStore> | null = null;

export function openLocalWorkspace(): Promise<OpenedLocalStore> {
  if (!opening) {
    // Loaded on demand so cloud installs never evaluate the local runtime.
    const next = Promise.all([import("./openLocalStore"), import("./deviceGoogle")]).then(
      ([{ openLocalStore }, { deviceGoogle }]) => openLocalStore({ google: deviceGoogle }),
    );
    opening = next;
    next.then(
      () => mobileLogger.info("local_workspace_open"),
      (error: unknown) => {
        mobileLogger.error("local_workspace_open_failed", describeErrorForDiagnostics(error));
        // Let the next caller try again rather than keep a failed open.
        if (opening === next) opening = null;
      },
    );
  }
  return opening;
}

export async function closeLocalWorkspace(): Promise<void> {
  const current = opening;
  opening = null;
  if (!current) return;
  try {
    await (await current).close();
  } catch {
    // Never opened, so there is nothing to close.
  }
}

/** Closes the workspace and deletes its database file. Used by the Danger Zone wipe. */
export async function deleteLocalWorkspace(): Promise<void> {
  await closeLocalWorkspace();
  try {
    await deleteDatabaseAsync(LOCAL_DATABASE_NAME);
  } catch (error) {
    // No file yet is the common case on cloud installs.
    mobileLogger.info("local_workspace_delete_skipped", describeErrorForDiagnostics(error));
  }
}
