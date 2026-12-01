import * as goalProgress from "../../../../../convex/goalProgress";
import * as goals from "../../../../../convex/goals";
import * as overdueReflow from "../../../../../convex/overdueReflow";
import * as taskImageCleanup from "../../../../../convex/taskImageCleanup";
import * as taskImages from "../../../../../convex/taskImages";
import * as tasks from "../../../../../convex/tasks";
import type { LocalModules } from "./localRuntime";

/**
 * The server modules local mode runs on the device, unchanged. Any function
 * outside these modules (and without a local override) is cloud-only and
 * rejects with CloudOnlyError. Image provider actions have local overrides
 * (`localImageOverrides.ts`).
 *
 * Only add a module here once its whole import graph is free of Node APIs,
 * network calls and server-only environment variables.
 */
export const localModules: LocalModules = {
  goalProgress,
  goals,
  overdueReflow,
  taskImageCleanup,
  taskImages,
  tasks,
};
