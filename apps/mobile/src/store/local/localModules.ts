import * as calendarImport from "../../../../../convex/calendarImport";
import * as gmailScan from "../../../../../convex/gmailScan";
import * as goalProgress from "../../../../../convex/goalProgress";
import * as goals from "../../../../../convex/goals";
import * as googleAccounts from "../../../../../convex/googleAccounts";
import * as intake from "../../../../../convex/intake";
import * as overdueReflow from "../../../../../convex/overdueReflow";
import * as sync from "../../../../../convex/sync";
import * as taskImageCleanup from "../../../../../convex/taskImageCleanup";
import * as taskImages from "../../../../../convex/taskImages";
import * as tasks from "../../../../../convex/tasks";
import type { LocalModules } from "./localRuntime";

/**
 * The server modules local mode runs on the device, unchanged. Any function
 * outside these modules (and without a local override) is cloud-only and
 * rejects with CloudOnlyError. Image provider actions and the Google account
 * link have local overrides (`localImageOverrides.ts`,
 * `localGoogleOverrides.ts`). Gmail and Calendar reach Google from the phone
 * with tokens from its own sign-in.
 *
 * Only add a module here once its whole import graph is free of Node APIs,
 * network calls and server-only environment variables.
 */
export const localModules: LocalModules = {
  calendarImport,
  gmailScan,
  goalProgress,
  goals,
  googleAccounts,
  intake,
  overdueReflow,
  sync,
  taskImageCleanup,
  taskImages,
  tasks,
};
