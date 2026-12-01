import { useCallback, useEffect, useMemo, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "../../../../convex/_generated/api";
import { hasCachedAuthSessionHint } from "../lib/auth-client";
import { isCloudAccessRequired } from "../lib/cloudAccess";
import { classifyError, mobileLogger } from "../lib/logger";
import { useSessionSource } from "../lib/sessionSourceContext";
import { useActiveWorkspace } from "../lib/workspaceMode";
import { useStoreMutation } from "../store";
import type { MobileTask } from "../components/TaskCard";
import type { TabKey } from "../components/BottomTabBar";

export type ToastAction = { label: string; run: () => void };

// Stores the user id whose storeUser/claimLegacyData bootstrap has completed
// on this device. The `pravah_` prefix keeps it inside the Danger Zone wipe.
const BOOTSTRAP_DONE_KEY = "pravah_bootstrap_done_v1";

export type ToastState = {
  kind: "error" | "info";
  message: string;
  /** Optional inline action, e.g. "Undo" after a swipe. */
  action?: ToastAction;
  durationMs?: number;
};

/**
 * Who the workspace belongs to. A cloud session is a Google sign-in; a local
 * session is the device itself, with no account and no email.
 */
export type WorkspaceSession = {
  kind: "cloud" | "local";
  user: { id: string; email: string | null };
};

export function useWorkspaceState() {
  const [activeTab, setActiveTab] = useState<TabKey>("inbox");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pendingMutations, setPendingMutations] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [optimisticTasks, setOptimisticTasks] = useState<MobileTask[] | null>(null);
  const [isAddSheetOpen, setIsAddSheetOpen] = useState(false);
  const [isEditSheetOpen, setIsEditSheetOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isKairoActive, setIsKairoActive] = useState(false);
  const [bootstrapReadyInternal, setBootstrapReadyInternal] = useState(false);
  const [bootstrapErrorInternal, setBootstrapErrorInternal] = useState<string | null>(null);
  const [bootstrapRetryNonce, setBootstrapRetryNonce] = useState(0);

  const workspace = useActiveWorkspace();
  const localOwnerId = workspace.mode === "local" ? workspace.ownerId : null;
  const sessionResult = useSessionSource();
  const cloudUser = sessionResult.data?.user ?? null;
  const cloudUserId = cloudUser?.id ?? null;
  const cloudUserEmail = cloudUser?.email ?? null;
  // Keyed on ids, not the session object: better-auth re-emits a new object
  // when the cached session is confirmed server-side.
  const session = useMemo<WorkspaceSession | null>(() => {
    if (localOwnerId) return { kind: "local", user: { id: localOwnerId, email: null } };
    if (cloudUserId) return { kind: "cloud", user: { id: cloudUserId, email: cloudUserEmail } };
    return null;
  }, [cloudUserEmail, cloudUserId, localOwnerId]);
  const sessionLoading = sessionResult.isPending;
  // The cached cloud workspace snapshot never stands in for local data.
  const hasCachedSessionHint = localOwnerId ? false : hasCachedAuthSessionHint();

  const storeUserMutation = useStoreMutation(api.users.store);
  const claimLegacyDataMutation = useStoreMutation(api.users.claimLegacyData);

  const showToast = useCallback((next: ToastState) => setToast(next), []);
  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    if (!toast) return;
    // Undo toasts linger a little longer so the action stays reachable.
    const timeout = setTimeout(
      () => setToast(null),
      toast.durationMs ?? (toast.action ? 5000 : 3200),
    );
    return () => clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    if (pendingMutations !== 0) return;
    queueMicrotask(() => setOptimisticTasks(null));
  }, [pendingMutations]);

  // Keyed on the user id, not the session object: better-auth re-emits a new
  // session identity when the cached hint is confirmed server-side, and an
  // object dependency made this effect run the whole bootstrap twice per launch.
  // A local workspace has no users row to create or legacy data to claim.
  const sessionUserId = cloudUserId;

  useEffect(() => {
    if (!sessionUserId) return;

    let cancelled = false;

    void (async () => {
      // storeUser is idempotent and claimLegacyData is a one-time migration,
      // so a user who has already bootstrapped on this device gets the UI
      // unblocked immediately while storeUser refreshes the profile in the
      // background; the already-claimed migration is skipped entirely.
      let alreadyBootstrapped = false;
      try {
        alreadyBootstrapped = (await AsyncStorage.getItem(BOOTSTRAP_DONE_KEY)) === sessionUserId;
      } catch {
        // Unreadable flag: fall back to the blocking first-login path.
      }

      if (!cancelled) {
        setBootstrapReadyInternal(alreadyBootstrapped);
        setBootstrapErrorInternal(null);
      }

      try {
        mobileLogger.info("bootstrap_start", {
          attempt: bootstrapRetryNonce + 1,
          background: alreadyBootstrapped,
        });
        await storeUserMutation({});
        mobileLogger.info("bootstrap_store_user_done");
        if (!alreadyBootstrapped) {
          // Must stay serial after storeUser: claimLegacyData needs the user
          // record to exist before it can stamp legacyDataClaimedAt.
          await claimLegacyDataMutation({});
          mobileLogger.info("bootstrap_claim_legacy_done");
        }
        try {
          await AsyncStorage.setItem(BOOTSTRAP_DONE_KEY, sessionUserId);
        } catch (error) {
          mobileLogger.warn("bootstrap_flag_persist_failed", {
            errorType: classifyError(error),
          });
        }
        if (!cancelled) {
          setBootstrapErrorInternal(null);
          setBootstrapReadyInternal(true);
          mobileLogger.info("bootstrap_ready");
        }
      } catch (error) {
        mobileLogger.warn("data_bootstrap_failed", {
          errorType: classifyError(error),
          attempt: bootstrapRetryNonce + 1,
          background: alreadyBootstrapped,
        });
        if (alreadyBootstrapped) {
          // Background refresh failed; the UI is already live on prior data,
          // so stay quiet and let the next launch retry.
          return;
        }
        const message = "Could not finish loading your workspace.";
        // An account without cloud access gets the access screen instead.
        if (!isCloudAccessRequired(error)) {
          showToast({
            kind: "error",
            message,
          });
        }
        if (!cancelled) {
          setBootstrapReadyInternal(false);
          setBootstrapErrorInternal(message);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [sessionUserId, storeUserMutation, claimLegacyDataMutation, showToast, bootstrapRetryNonce]);

  const isDataBootstrapReady = localOwnerId ? true : session ? bootstrapReadyInternal : false;
  const bootstrapError = cloudUserId ? bootstrapErrorInternal : null;
  const effectiveOptimisticTasks = pendingMutations === 0 ? null : optimisticTasks;

  const retryBootstrap = useCallback(() => {
    if (!cloudUserId) return;
    setBootstrapReadyInternal(false);
    setBootstrapErrorInternal(null);
    setBootstrapRetryNonce((n) => n + 1);
  }, [cloudUserId]);

  return {
    session,
    sessionLoading,
    activeTab,
    setActiveTab,
    isRefreshing,
    setIsRefreshing,
    pendingMutations,
    setPendingMutations,
    toast,
    showToast,
    dismissToast,
    optimisticTasks: effectiveOptimisticTasks,
    setOptimisticTasks,
    isAddSheetOpen,
    setIsAddSheetOpen,
    isEditSheetOpen,
    setIsEditSheetOpen,
    isSettingsModalOpen,
    setIsSettingsModalOpen,
    isKairoActive,
    setIsKairoActive,
    isDataBootstrapReady,
    bootstrapError,
    retryBootstrap,
    hasCachedSessionHint,
  };
}
