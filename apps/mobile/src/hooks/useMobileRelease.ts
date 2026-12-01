import { useCallback, useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import * as Updates from "expo-updates";
import * as Application from "expo-application";
import { api } from "../../../../convex/_generated/api";
import {
  manifestReleaseVersion,
  resolveMobileReleaseState,
  runningReleaseVersion,
} from "../lib/mobileReleaseState";
import { createMobileUpdateCheck } from "../lib/mobileUpdateCheck";
import { mobileLogger } from "../lib/logger";
import { useCloudFeatures } from "../lib/workspaceMode";
import { useStoreQuery } from "../store";

const RUNNING_VERSION = runningReleaseVersion({
  manifest: Updates.manifest,
  bundleVersion: process.env.EXPO_PUBLIC_MOBILE_RELEASE_VERSION,
  nativeVersion: Application.nativeApplicationVersion,
});
const NATIVE_RUNTIME = Updates.runtimeVersion || "native-dev";
const checks = createMobileUpdateCheck({
  isEnabled: Updates.isEnabled,
  check: () => Updates.checkForUpdateAsync(),
  fetch: () => Updates.fetchUpdateAsync(),
  record: (state) =>
    mobileLogger.info("ota_check_state", {
      ...state,
      runningVersion: RUNNING_VERSION,
      updateId: Updates.updateId,
      runtime: NATIVE_RUNTIME,
      channel: Updates.channel,
    }),
});
let lastAutomaticCheck = 0;
function automaticCheck() {
  if (Date.now() - lastAutomaticCheck < 60_000) return;
  lastAutomaticCheck = Date.now();
  void checks.check();
}

export function useMobileRelease() {
  // Release control lives in Convex. A local workspace never asks, so it
  // gets no release notes or minimum-runtime gate; OTA checks still run.
  const cloudFeatures = useCloudFeatures();
  const control = useStoreQuery(api.mobileReleases.getState, cloudFeatures ? {} : "skip");
  const publishedReleasesResult = useStoreQuery(
    api.mobileReleases.listPublished,
    cloudFeatures ? { limit: 10 } : "skip",
  );
  const { isUpdatePending, downloadedUpdate, currentlyRunning } =
    Updates.useUpdates();
  const otaCheck = useSyncExternalStore(
    checks.subscribe,
    checks.snapshot,
    checks.snapshot,
  );
  useEffect(() => {
    automaticCheck();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") automaticCheck();
    });
    return () => subscription.remove();
  }, []);
  const restartToUpdate = useCallback(async () => {
    if (isUpdatePending) await Updates.reloadAsync();
  }, [isUpdatePending]);
  return {
    ...resolveMobileReleaseState({
      runningVersion: RUNNING_VERSION,
      nativeRuntime: NATIVE_RUNTIME,
      control,
      updateDownloaded: isUpdatePending,
      downloadedVersion: manifestReleaseVersion(downloadedUpdate?.manifest),
    }),
    installedVersion: Application.nativeApplicationVersion,
    runningUpdateId: currentlyRunning.updateId,
    downloadedUpdateId: downloadedUpdate?.updateId,
    isUpdatePending,
    otaCheck,
    checkForOtaUpdate: checks.check,
    publishedReleases: publishedReleasesResult ?? [],
    isLoadingPublishedReleases: cloudFeatures && publishedReleasesResult === undefined,
    restartToUpdate,
  };
}
