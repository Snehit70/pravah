import { useCallback, useEffect, useRef, useState } from "react";
import type { MobileTask } from "../components/TaskCard";
import { retryQueueStorage } from "../lib/retry-queue-storage";
import { classifyError, mobileLogger } from "../lib/logger";
import {
  hydrateWorkspaceSnapshot,
  prepareWorkspaceSnapshotForPersist,
  retainCachedLaterTasks,
  type WorkspaceSnapshot,
} from "../lib/workspace-snapshot";

const WORKSPACE_SNAPSHOT_STORAGE_KEY = "pravah_mobile_workspace_snapshot_v1";

type UseWorkspaceSnapshotOptions = {
  canHydrate: boolean;
  shouldPersist: boolean;
  inboxTasks: MobileTask[];
  scheduledTasks: MobileTask[];
  completedTasks: MobileTask[];
  scheduledScopeEnd?: string;
};

/** Deletes the stored snapshot. For sign-out paths that run while no
 *  workspace is mounted, such as the cloud access screen. */
export async function removeWorkspaceSnapshot() {
  try {
    await retryQueueStorage.removeItem(WORKSPACE_SNAPSHOT_STORAGE_KEY);
  } catch (error) {
    mobileLogger.warn("workspace_snapshot_clear_failed", {
      errorType: classifyError(error),
    });
  }
}

export function useWorkspaceSnapshot({
  canHydrate,
  shouldPersist,
  inboxTasks,
  scheduledTasks,
  completedTasks,
  scheduledScopeEnd,
}: UseWorkspaceSnapshotOptions) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  // Monotonic token bumped on every clear. Async work (hydration reads,
  // persist writes) captures the token before awaiting storage and drops or
  // undoes its result if the token changed in the meantime, so an in-flight
  // read/write cannot resurrect a snapshot that sign-out asked to drop.
  const clearTokenRef = useRef(0);
  const latestSnapshotRef = useRef<WorkspaceSnapshot | null>(null);

  useEffect(() => {
    let cancelled = false;
    const tokenAtStart = clearTokenRef.current;
    void retryQueueStorage
      .getItem(WORKSPACE_SNAPSHOT_STORAGE_KEY)
      .then((raw) => {
        if (cancelled) return;
        // A clear that fired while we were reading must win — otherwise the
        // pre-clear read result would call setSnapshot(next) below and
        // reintroduce the prior account's data after sign-out.
        if (clearTokenRef.current !== tokenAtStart) {
          setIsHydrated(true);
          return;
        }
        if (!canHydrate || !raw) {
          setIsHydrated(true);
          return;
        }
        const next = hydrateWorkspaceSnapshot(raw);
        if (next) {
          latestSnapshotRef.current = next;
          setSnapshot(next);
          mobileLogger.info("workspace_snapshot_hydrated", {
            inboxCount: next.inboxTasks.length,
            timelineCount: next.scheduledTasks.length,
            completedCount: next.completedTasks.length,
          });
        }
        setIsHydrated(true);
      })
      .catch((error) => {
        if (cancelled) return;
        mobileLogger.warn("workspace_snapshot_hydration_failed", {
          errorType: classifyError(error),
        });
        setIsHydrated(true);
      });

    return () => {
      cancelled = true;
    };
  }, [canHydrate]);

  useEffect(() => {
    if (!shouldPersist || !isHydrated) return;
    const next = prepareWorkspaceSnapshotForPersist({
      capturedAt: Date.now(),
      inboxTasks,
      scheduledTasks: retainCachedLaterTasks(latestSnapshotRef.current,
        {inboxTasks, scheduledTasks, completedTasks}, scheduledScopeEnd),
      completedTasks,
    });
    const tokenAtStart = clearTokenRef.current;
    latestSnapshotRef.current = next;
    void retryQueueStorage
      .setItem(WORKSPACE_SNAPSHOT_STORAGE_KEY, JSON.stringify(next))
      .then(() => {
        if (clearTokenRef.current === tokenAtStart) return;
        return retryQueueStorage.removeItem(WORKSPACE_SNAPSHOT_STORAGE_KEY);
      })
      .catch((error) => {
        mobileLogger.warn("workspace_snapshot_persist_failed", {
          errorType: classifyError(error),
        });
      });
  }, [completedTasks, inboxTasks, scheduledTasks, shouldPersist, scheduledScopeEnd, isHydrated]);

  const clearSnapshot = useCallback(async () => {
    clearTokenRef.current += 1;
    setSnapshot(null);
    latestSnapshotRef.current = null;
    await removeWorkspaceSnapshot();
  }, []);

  return {
    snapshot,
    isHydrated,
    clearSnapshot,
  };
}
