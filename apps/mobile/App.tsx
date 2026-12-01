import { StatusBar } from "expo-status-bar";
import * as Crypto from "expo-crypto";
import { ObserveRoot, useObserve } from "expo-observe";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  Animated as LegacyAnimated,
  Appearance,
  AppState,
  BackHandler,
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import Animated, { Easing, FadeIn, withTiming } from "react-native-reanimated";
import {
  selectStore,
  type PravahStore,
  useStoreAction,
  useStoreClient,
  useStoreMutation,
  useStorePaginatedQuery,
  useStoreQuery,
} from "./src/store";
import { convexStore } from "./src/store/convexStore";
import { CloudSessionSource } from "./src/lib/sessionSource";
import { closeLocalWorkspace, deleteLocalWorkspace, openLocalWorkspace } from "./src/store/local/localWorkspace";
import { uploadLocally } from "./src/store/local/localImageOverrides";
import {
  ActiveWorkspaceContext,
  loadWorkspaceMode,
  resetWorkspaceMode,
  setWorkspaceMode,
  useCloudFeatures,
  useWorkspaceMode,
  type WorkspaceMode,
} from "./src/lib/workspaceMode";
import { isCloudAccessBlocked, isCloudAccessRequired } from "./src/lib/cloudAccess";
import { useConfirm } from "./src/hooks/useConfirm";
import {
  cancelSyncRequest,
  checkSyncRequest,
  completeSyncRequest,
  loadSyncRequest,
  resetSyncRequest,
} from "./src/lib/syncRequest";
import type { UploadProgress } from "./src/lib/syncUpload";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { authStorageReady } from "./src/lib/auth-client";
import {
  useFonts as useGeistFonts,
  Geist_400Regular,
  Geist_500Medium,
  Geist_600SemiBold,
  Geist_700Bold,
} from "@expo-google-fonts/geist";
import { GeistMono_500Medium } from "@expo-google-fonts/geist-mono";
import { ConvexClientProvider } from "./src/lib/convex";
import { isIsoDate, toIsoDate } from "./src/lib/dates";
import { imageTransferTrace } from "./src/lib/taskImageUploadDiagnostics";
import { classifyError, createActionId, mobileLogger } from "./src/lib/logger";
import {
  getDiagnosticsSnapshot,
  initializeDiagnostics,
  recordDiagnosticEvent,
  setDiagnosticScreen,
  shutdownDiagnostics,
  type DiagnosticEvent,
} from "./src/lib/diagnostics";
import { shareDiagnosticsBundle } from "./src/lib/diagnosticsExport";
import { useGoalLinks, useGoals } from "./src/hooks/useGoals";
import { useConvexGoalsSync } from "./src/hooks/useConvexGoalsSync";
import { useGoalMutations } from "./src/hooks/useGoalMutations";

import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import {
  colors,
  fonts,
  radii,
  spacing,
  typography,
} from "./src/theme/tokens";
import {
  createThemedStyles,
  setThemeRuntime,
} from "./src/theme/themeRuntime";
import { TaskCard, type MobileTask } from "./src/components/TaskCard";
import { TaskImageBudgetNotice } from "./src/components/TaskImageBudgetNotice";
import { BottomTabBar, type TabKey } from "./src/components/BottomTabBar";
import { GridBackground } from "./src/components/GridBackground";
import { Kairo } from "./src/components/Kairo";
import { BootScreen } from "./src/components/BootScreen";
import { BrandMark } from "./src/components/BrandMark";
import { AddTaskSheet, type AddTaskSheetRef } from "./src/components/AddTaskSheet";
import { EditTaskSheet, type EditTaskSheetRef } from "./src/components/EditTaskSheet";
import type { TaskImageRetryState } from "./src/components/TaskImageFilmstrip";
import { MobileAuthScreen } from "./src/components/MobileAuthScreen";
import { RootErrorBoundary } from "./src/components/RootErrorBoundary";
import { ScreenErrorBoundary } from "./src/components/ScreenErrorBoundary";
import { SettingsSheet } from "./src/components/SettingsSheet";
import { ConfirmProvider } from "./src/components/ConfirmDialog";
import { DiagnosticsPanel } from "./src/components/DiagnosticsPanel";
import { CompletedTaskSheet } from "./src/components/CompletedTaskSheet";
import { OverdueTriageSheet } from "./src/components/OverdueTriageSheet";
import { InboxScreen } from "./src/screens/InboxScreen";
import { TimelineScreen } from "./src/screens/TimelineScreen";
import { TimelineLayoutToggle } from "./src/components/TimelineLayoutToggle";
import { InsightsScreen } from "./src/screens/InsightsScreen";
import { GoalsScreen } from "./src/screens/GoalsScreen";
import { useRetryQueue, type RetryPayload } from "./src/hooks/useRetryQueue";
import { useTaskMutations } from "./src/hooks/useTaskMutations";
import { useTaskQueries } from "./src/hooks/useTaskQueries";
import { useWorkspaceSnapshot } from "./src/hooks/useWorkspaceSnapshot";
import { clearHomeWidgets, useHomeWidgetSync, useWidgetDeepLinks } from "./src/widget/useHomeWidget";
import { useGoogleLinkReturn } from "./src/hooks/useGoogleLinkReturn";
import type { WidgetLinkTarget } from "./src/widget/widgetLinks";
import { useWorkspaceState } from "./src/hooks/useWorkspaceState";
import { useGoogleAuth } from "./src/hooks/useGoogleAuth";
import { useNotificationsSettings } from "./src/hooks/useNotificationsSettings";
import { useMobileRelease } from "./src/hooks/useMobileRelease";
import { useReminderSync } from "./src/hooks/useReminderSync";
import { useReducedMotion } from "./src/hooks/useReducedMotion";
import { useDisplayWorkspace } from "./src/hooks/useDisplayWorkspace";
import { resetPreferencesStore, useUserPreferences } from "./src/hooks/useUserPreferences";
import { useOverdueTriageController } from "./src/features/overdue-triage/controller";
import { isTaskInInbox } from "./src/lib/taskState";
import { hasPriorityBoundaryViolation } from "./src/lib/taskLifecycle";
import type { BulkTaskInput } from "./src/lib/bulkTaskCapture";
import { resolveStartupTab } from "./src/lib/tabOrder";
import { feedback } from "./src/lib/feedback";
import { createTaskImageCoordinator, MAX_TASK_IMAGE_COUNT } from "./src/lib/taskImageCoordinator";
import {
  asyncStorageImageMoveStore,
  runImageMove,
  stageImageMove,
  type AddMovedImage,
  type ImageMoveFiles,
} from "./src/lib/imageMove";
import { buildTaskMetadataExport } from "./src/lib/task-metadata-export";
import {
  acquireTaskImageSource,
  acquireTaskImageSources,
  abortPreparedTaskImageUpload,
  normalizeTaskImage,
  deleteLocalTaskImage,
  downloadLocalTaskImage,
  holdLocalTaskImageForMove,
  persistTaskImageSource,
  readLocalTaskImage,
  removeHeldTaskImage,
  removeTaskImageSource,
  resolveTaskImageSource,
  uploadPreparedTaskImage,
  writeLocalTaskImage,
} from "./src/lib/taskImageNative";
import {
  LOCAL_TASK_IMAGE_INDEX_KEY,
  rememberLocalTaskImage,
  resolveTaskImageBytes,
  retainLocalTaskImages,
} from "./src/lib/taskImageLibrary";
import {
  AlertCircleIcon,
  CloseIcon,
  InfoCircleIcon,
  SyncLoopIcon,
} from "./src/components/UiIcons";
import AppSettingsIcon from "./src/assets/icons/app-settings.svg";
import KairoMarkIcon from "./src/assets/icons/settings-kairo.svg";

const TASK_IMAGE_MANIFEST_STORAGE_PREFIX = "@pravah/task-image-manifest:";
const EMPTY_TASKS: MobileTask[] = [];
const taskImageManifestStore = {
  async load(ownerScope: string) {
    const raw = await AsyncStorage.getItem(`${TASK_IMAGE_MANIFEST_STORAGE_PREFIX}${ownerScope}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  },
  async save(ownerScope: string, manifest: unknown) {
    await AsyncStorage.setItem(
      `${TASK_IMAGE_MANIFEST_STORAGE_PREFIX}${ownerScope}`,
      JSON.stringify(manifest)
    );
  },
};

// ── Helpers ────────────────────────────────────────────────────────────

function normalizeDeadlineInput(raw: string): { value?: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: undefined };
  if (!isIsoDate(trimmed)) {
    return { error: "Use YYYY-MM-DD for deadline." };
  }
  return { value: trimmed };
}

// Custom entering animation for tab screens — 8px upward reveal + fade.
// Defined outside the component so it's a stable worklet reference.
function tabEnter() {
  'worklet';
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 8 }] },
    animations: {
      opacity: withTiming(1, { duration: 220, easing: Easing.out(Easing.cubic) }),
      transform: [{ translateY: withTiming(0, { duration: 220, easing: Easing.out(Easing.cubic) }) }],
    },
  };
}

// ── Main App ───────────────────────────────────────────────────────────

function MobileApp() {
  const { markInteractive } = useObserve();
  const convex = useStoreClient();
  const confirm = useConfirm();
  // False in local mode: Google and agent features need the cloud.
  const cloudFeatures = useCloudFeatures();
  const storedWorkspaceMode = useWorkspaceMode();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const tabEnterAnimation = reducedMotion ? undefined : tabEnter;
  const addTaskSheetRef = useRef<AddTaskSheetRef>(null);
  const editTaskSheetRef = useRef<EditTaskSheetRef>(null);
  const lastListStateLogMsRef = useRef<number>(0);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  // Measured so the floating toast can sit just under the header.
  const [headerHeight, setHeaderHeight] = useState(0);
  const [diagnosticEvents, setDiagnosticEvents] = useState<DiagnosticEvent[]>([]);
  const [selectedCompletedTask, setSelectedCompletedTask] = useState<MobileTask | null>(null);
  const [focusGoalId, setFocusGoalId] = useState<string | null>(null);
  const [isGoalDetailOpen, setIsGoalDetailOpen] = useState(false);
  const [isAuthStorageReady, setIsAuthStorageReady] = useState(false);
  const hasLoggedPostLoginRef = useRef(false);
  const didMarkInteractiveRef = useRef(false);
  const didApplyStartupTabRef = useRef(false);
  const didManuallyChangeTabRef = useRef(false);
  // Tabs lazy-mount on first visit and then stay mounted (hidden via
  // display:none), so revisits are instant: no remount, no re-run of the
  // entrance cascade, and list scroll positions survive. A ref (not state)
  // because it only ever grows and the activeTab change already re-renders.
  const visitedTabsRef = useRef<Set<TabKey>>(new Set());

  const {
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
    optimisticTasks,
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
  } = useWorkspaceState();

  useEffect(() => {
    void authStorageReady.then(() => setIsAuthStorageReady(true));
  }, []);
  visitedTabsRef.current.add(activeTab);

  const googleWebClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
  const googleIosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || undefined;
  const { prefs, ready: preferencesReady } = useUserPreferences();
  const mobileRelease = useMobileRelease();
  const systemAppearance = useColorScheme();
  const resolvedAppearance =
    prefs.theme === "system"
      ? systemAppearance === "dark" ? "dark" : "light"
      : prefs.theme;

  useEffect(() => {
    setThemeRuntime(resolvedAppearance, prefs.accentColor);
  }, [prefs.accentColor, resolvedAppearance]);

  useEffect(() => {
    Appearance.setColorScheme(
      prefs.theme === "system" ? "unspecified" : prefs.theme,
    );
  }, [prefs.theme]);

  const handleTabChange = useCallback(
    (nextTab: typeof activeTab) => {
      didManuallyChangeTabRef.current = true;
      if (nextTab !== "goals") setFocusGoalId(null);
      setActiveTab(nextTab);
    },
    [setActiveTab],
  );

  // ── Auth ────────────────────────────────────────────────────────────

  const {
    isSigningIn,
    isSigningOut,
    canGoogleSignIn,
    handleGoogleSignIn,
    handleSignOut: googleSignOut,
  } = useGoogleAuth({ googleWebClientId, googleIosClientId, showToast });

  const handleUseWithoutAccount = useCallback(async () => {
    const accepted = await confirm({
      title: "Use Pravah without an account?",
      message:
        "Tasks and Goals stay only on this phone. Already use Pravah? Continue with Google instead to keep your data.",
      confirmLabel: "Use on this phone",
    });
    if (!accepted) return;
    mobileLogger.info("workspace_mode_chosen", { mode: "local" });
    await setWorkspaceMode("local");
  }, [confirm]);

  // Installs from before local mode stored no choice. A cloud session is the
  // choice; record it so the sign-in screen is skipped on the next launch.
  const sessionKind = session?.kind;
  useEffect(() => {
    if (storedWorkspaceMode === null && sessionKind === "cloud") {
      void setWorkspaceMode("cloud");
    }
  }, [sessionKind, storedWorkspaceMode]);

  // A local workspace that asked for sync checks the answer when the app
  // comes to the foreground (with backoff while it stays pending). Nothing
  // else in local mode talks to Pravah's servers.
  const isLocalWorkspace = storedWorkspaceMode === "local";
  useEffect(() => {
    if (!isLocalWorkspace) return;
    let cancelled = false;
    const check = async () => {
      try {
        if ((await loadSyncRequest()).status !== "pending") return;
        const { syncRequestDeps } = await import("./src/lib/syncRequestCloud");
        const next = await checkSyncRequest(syncRequestDeps);
        if (!cancelled && next.status === "approved") {
          showToast({ kind: "info", message: "Sync approved. See Settings, Account." });
        }
      } catch (error) {
        mobileLogger.warn("sync_request_check_failed", { errorType: classifyError(error) });
      }
    };
    void check();
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") void check();
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [isLocalWorkspace, showToast]);

  // ── Notifications ────────────────────────────────────────────────────

  const {
    notificationPermissionState,
    isNotificationsBusy,
    notificationsEnabled,
    requestNotificationsAccess,
    sendTestNotification,
  } = useNotificationsSettings(showToast);

  // ── Data ────────────────────────────────────────────────────────────

  const [laterDatesRequested, setLaterDatesRequested] = useState(false);
  const [selectedGoalForTasks, setSelectedGoalForTasks] = useState<string | null>(null);
  const progressSummary = useStoreQuery(api.goalProgress.list, session ? {} : "skip");
  const prepareProgress = useStoreMutation(api.goalProgress.prepare);
  const progressReady = progressSummary?.ready;
  useEffect(() => {
    if (session && progressReady === false) void prepareProgress({}).catch(error =>
      mobileLogger.warn("goal_progress_prepare_failed", {errorType: classifyError(error)}));
  }, [session, progressReady, prepareProgress]);
  const goalDetails = useStorePaginatedQuery(api.goals.listTasks,
    session && activeTab === "goals" && selectedGoalForTasks ? {goalClientId: selectedGoalForTasks} : "skip",
    {initialNumItems: 50});
  // The timeline subscribes to overdue + the next 14 days. Later dates are a
  // second, disjoint query that starts only when the user scrolls past the
  // near window, or when a surface that needs every task opens. The request
  // latches for the session so tab switches never churn the subscription.
  const nearTimelineEndDate = new Date();
  nearTimelineEndDate.setDate(nearTimelineEndDate.getDate() + 14);
  const nearTimelineEnd = toIsoDate(nearTimelineEndDate);
  const needsWholeTimeline = isKairoActive || activeTab === "goals" || activeTab === "insights";
  if (needsWholeTimeline && !laterDatesRequested) setLaterDatesRequested(true);
  const includeLaterTimeline = laterDatesRequested || needsWholeTimeline;
  const requestLaterDates = useCallback(() => setLaterDatesRequested(true), []);

  const includeCompletedHistory =
    isKairoActive || activeTab === "insights" || (activeTab === "goals" && !progressSummary?.ready);
  const {
    today,
    tomorrow,
    weekEnd,
    inboxTasks,
    scheduledTasks,
    completedTasks,
    allWorkspaceTasks,
    timelineSections,
    isInboxLoading,
    isTimelineLoading,
    isLaterTimelineLoading,
    hasLaterTimeline,
    isCompletedLoading,
    isAllTasksReady,
    isImageCollectionsReady,
    imageCollections,
    retainedImageIds,
  } = useTaskQueries({
    isAuthenticated: Boolean(session),
    includeCompletedHistory,
    nearTimelineEnd,
    includeLaterTimeline,
    includeCompletedToday: activeTab === "timeline",
    includeImages:
      activeTab === "inbox" ||
      activeTab === "timeline" ||
      activeTab === "goals" ||
      activeTab === "insights",
  });
  const taskImageBudgetStatus = useStoreQuery(
    api.taskImageBudget.getOwnerBudgetStatus,
    session && cloudFeatures && isAuthStorageReady ? {} : "skip"
  );

  // Until later dates arrive, live data covers only the near window: the
  // snapshot keeps its cached later tasks and the display filters them out.
  const timelineScopeEnd = hasLaterTimeline ? undefined : nearTimelineEnd;
  const hasLiveWorkspaceData =
    !isInboxLoading &&
    !isTimelineLoading &&
    !isCompletedLoading &&
    isImageCollectionsReady;
  const { snapshot: workspaceSnapshot, isHydrated: isWorkspaceSnapshotHydrated, clearSnapshot } =
    useWorkspaceSnapshot({
      canHydrate: hasCachedSessionHint,
      // Local data loads from the device in milliseconds; no snapshot needed.
      shouldPersist: session?.kind === "cloud" && hasLiveWorkspaceData,
      inboxTasks,
      scheduledTasks,
      completedTasks,
      scheduledScopeEnd: timelineScopeEnd,
    });

  const {
    shouldRenderOptimisticShell,
    shouldUseWorkspaceSnapshot,
    displayInboxTasks,
    displayScheduledTasks,
    displayCompletedTasks,
    workspaceTaskCorpus,
    displayTimelineSections,
    displayInboxCount,
    displayOverdueCount,
    displayCompletedCount,
    activeServerTasks,
    visibleTasks,
    isActiveListLoading,
    isGoalsTaskDataLoading,
    isTimelineTriageReady,
    isBootShellLoading,
    kairoTasks,
  } = useDisplayWorkspace({
    activeTab,
    sessionReady: Boolean(session),
    sessionLoading,
    hasCachedSessionHint,
    today,
    timelineEndDate: timelineScopeEnd,
    inboxTasks,
    scheduledTasks,
    completedTasks,
    allWorkspaceTasks,
    loading: {
      inbox: isInboxLoading,
      timeline: isTimelineLoading,
      completed: isCompletedLoading,
      allTasksReady: isAllTasksReady,
      imageCollectionsReady: isImageCollectionsReady,
    },
    snapshot: workspaceSnapshot,
    isSnapshotHydrated: isWorkspaceSnapshotHydrated,
    optimisticTasks,
  });

  // Completed history is only subscribed while Progress (or un-summarised
  // Goals) is open. Progress stays mounted when hidden, so without this it
  // recomputed from today-only data while away and redrew every chart from
  // partial numbers on return. Hold the last full-history pair instead and
  // swap in fresh data once the query resolves. Live data only: the snapshot
  // path rebuilds its corpus array every render, which would loop here.
  const hasFullHistory =
    includeCompletedHistory && isAllTasksReady && !shouldUseWorkspaceSnapshot;
  const [progressData, setProgressData] = useState<{
    ownerScope: string;
    tasks: MobileTask[];
    completedTasks: MobileTask[];
  } | null>(null);
  const progressOwner = session?.user?.id;
  if (progressData && progressData.ownerScope !== progressOwner) {
    setProgressData(null);
  } else if (
    progressOwner &&
    hasFullHistory &&
    (progressData?.tasks !== workspaceTaskCorpus ||
      progressData?.completedTasks !== displayCompletedTasks)
  ) {
    setProgressData({ ownerScope: progressOwner, tasks: workspaceTaskCorpus, completedTasks: displayCompletedTasks });
  }
  const visibleProgressData = progressData?.ownerScope === progressOwner ? progressData : null;

  const addTaskMutation = useStoreMutation(api.tasks.addTask);
  const addTaskImagesMutation = useStoreMutation(api.taskImages.addTaskImages);
  const markTaskImageUploadFailedMutation = useStoreMutation(api.taskImages.markUploadFailed);
  const discardUnclaimedUploadMutation = useStoreMutation(api.taskImages.discardUnclaimedUpload);
  const stageTaskImageMutation = useStoreMutation(api.taskImages.stageImageUpload);
  const issueTaskImageGrant = useStoreAction(api.taskImageActions.issueUploadGrant);
  const reconcileTaskImageAttempt = useStoreAction(api.taskImageActions.reconcileUploadAttempt);
  const submitTaskImageResult = useStoreAction(api.taskImageActions.submitUploadResult);
  const resolveTaskImageAction = useStoreAction(api.taskImageActions.resolveTaskImage);
  const reorderTaskImagesMutation = useStoreMutation(api.taskImages.reorderTaskImages);
  const updateTaskImageCaptionMutation = useStoreMutation(api.taskImages.updateTaskImageCaption);
  const removeTaskImageMutation = useStoreMutation(api.taskImages.removeTaskImage);
  const restoreTaskImageMutation = useStoreMutation(api.taskImages.restoreTaskImage);
  const updateTaskMutation = useStoreMutation(api.tasks.updateTask);
  const completeTaskMutation = useStoreMutation(api.tasks.completeTask);
  useHomeWidgetSync({
    signedIn: Boolean(session),
    sessionLoading,
    hasLiveData: hasLiveWorkspaceData && isDataBootstrapReady,
    inboxTasks,
    scheduledTasks,
    completedTasks,
    accent: prefs.accentColor,
    theme: prefs.theme,
  });
  const moveTaskMutation = useStoreMutation(api.tasks.moveTask);
  const unscheduleTaskMutation = useStoreMutation(api.tasks.unscheduleTask);
  const rescheduleTasksMutation = useStoreMutation(api.tasks.rescheduleTasks);
  const reopenTaskMutation = useStoreMutation(api.tasks.reopenTask);
  const softDeleteTaskMutation = useStoreMutation(api.tasks.softDeleteTask);
  const restoreTaskMutation = useStoreMutation(api.tasks.restoreTask);
  const applyOverdueReflowMutation = useStoreMutation(api.overdueReflow.apply);
  const undoOverdueReflowMutation = useStoreMutation(api.overdueReflow.undo);
  const taskImageCoordinator = useMemo(
    () =>
      createTaskImageCoordinator({
        createUploadId: () => `upl_${Crypto.randomUUID().replace(/-/g, "")}`,
        acquireSource: acquireTaskImageSource,
        acquireSources: acquireTaskImageSources,
        normalize: normalizeTaskImage,
        sourceStore: {
          persist: persistTaskImageSource,
          resolve: resolveTaskImageSource,
          remove: removeTaskImageSource,
        },
        libraryStore: {
          save: async (taskImageId, sourceUri) => {
            const stored = await writeLocalTaskImage(taskImageId, sourceUri);
            if (!stored) return;
            await rememberLocalTaskImage(
              taskImageId,
              () => AsyncStorage.getItem(LOCAL_TASK_IMAGE_INDEX_KEY),
              (value) => AsyncStorage.setItem(LOCAL_TASK_IMAGE_INDEX_KEY, value),
            );
          },
        },
        ownerScope: () => session?.user?.id,
        manifestStore: taskImageManifestStore,
        stage: async (image) => {
          await stageTaskImageMutation(image);
        },
        issueGrant: issueTaskImageGrant,
        reconcileAttempt: async ({ uploadId, attempt, restartAttempt }) => {
          const result = await reconcileTaskImageAttempt({ uploadId, attempt, restartAttempt });
          if (result.status === "ready") return { status: "ready" as const };
          if (result.status === "absent") return { status: "absent" as const, attempt: result.attempt };
          if (result.status === "unknown") return { status: "unknown" as const };
          if (result.status === "failed") {
            return { status: "failed" as const, attempt: result.attempt, failure: result.failure };
          }
          return { status: result.status, attempt: result.attempt };
        },
        // Local mode keeps images on the phone: the upload is a no-op and
        // the device marks the record ready (localImageOverrides.ts).
        upload: cloudFeatures ? uploadPreparedTaskImage : uploadLocally,
        abortUpload: cloudFeatures ? ({ uploadId }) => abortPreparedTaskImageUpload(uploadId) : undefined,
        discardUnclaimedUpload: ({ uploadId }) => discardUnclaimedUploadMutation({ uploadId }).then(() => undefined),
        verify: async (result) => {
          const startedAt = performance.now();
          const response = await submitTaskImageResult(result);
          mobileLogger.info("image_server_confirmation", { transferTrace: imageTransferTrace(result.uploadId), state: response.state, elapsedMs: Math.round(performance.now() - startedAt) });
          return response;
        },
        recordTransition: ({ uploadId, ...event }) => mobileLogger.info("image_upload_transition", { ...event, transferTrace: imageTransferTrace(uploadId) }),
        reportFailure: ({ uploadId, failureCode, attempt }) =>
          markTaskImageUploadFailedMutation({ uploadId, failureCode, attempt }).then(() => undefined),
      }),
    [
      cloudFeatures,
      issueTaskImageGrant,
      reconcileTaskImageAttempt,
      markTaskImageUploadFailedMutation,
      discardUnclaimedUploadMutation,
      stageTaskImageMutation,
      submitTaskImageResult,
      session?.user?.id,
    ]
  );
  const taskImageByteStore = useMemo(() => ({
    read: async (taskImageId: string) => {
      const local = await readLocalTaskImage(taskImageId);
      if (local) return local;
      const staged = await taskImageCoordinator.resolveLocalTaskImage(taskImageId);
      // Hydration may have archived a completed upload into the library.
      return staged ?? readLocalTaskImage(taskImageId);
    },
    writeFromFile: async (taskImageId: string, sourceUri: string) => {
      const stored = await writeLocalTaskImage(taskImageId, sourceUri);
      if (stored) {
        await rememberLocalTaskImage(
          taskImageId,
          () => AsyncStorage.getItem(LOCAL_TASK_IMAGE_INDEX_KEY),
          (value) => AsyncStorage.setItem(LOCAL_TASK_IMAGE_INDEX_KEY, value),
        );
      }
      return stored;
    },
    writeFromUrl: async (taskImageId: string, url: string) => {
      const stored = await downloadLocalTaskImage(taskImageId, url);
      if (stored) {
        await rememberLocalTaskImage(
          taskImageId,
          () => AsyncStorage.getItem(LOCAL_TASK_IMAGE_INDEX_KEY),
          (value) => AsyncStorage.setItem(LOCAL_TASK_IMAGE_INDEX_KEY, value),
        );
      }
      return stored;
    },
  }), [taskImageCoordinator]);
  const resolveTaskImage = useCallback(
    (taskImageId: string, variant: "card" | "detail", options?: { download?: boolean }) =>
      resolveTaskImageBytes({
        taskImageId,
        variant,
        allowDownload: options?.download !== false,
        store: taskImageByteStore,
        resolveRemote: async (id, remoteVariant) => {
          const result = await resolveTaskImageAction({
            taskImageId: id as Id<"taskImages">,
            variant: remoteVariant,
          });
          if (result.kind === "ready" || result.kind === "not_found" || result.kind === "state") return result;
          return { kind: "not_found" as const };
        },
        onIo: (event) => {
          recordDiagnosticEvent("image_io", "debug", event, "network");
        },
      }),
    [resolveTaskImageAction, taskImageByteStore],
  );
  const retainedImageKey = retainedImageIds?.join("\n") ?? null;
  useEffect(() => {
    if (!retainedImageIds) return;
    let cancelled = false;
    const protectedIds = new Set(
      taskImageCoordinator.getViewStates().flatMap((image) => image.taskImageId ? [image.taskImageId] : []),
    );
    void retainLocalTaskImages({
      nextIds: new Set(retainedImageIds),
      protectedIds,
      readIndex: () => AsyncStorage.getItem(LOCAL_TASK_IMAGE_INDEX_KEY),
      writeIndex: (value) => AsyncStorage.setItem(LOCAL_TASK_IMAGE_INDEX_KEY, value),
      remove: deleteLocalTaskImage,
    }).then((forgotten) => {
      if (cancelled || forgotten.length === 0) return;
      recordDiagnosticEvent("image_io", "info", { outcome: "deleted", count: forgotten.length }, "sync");
    });
    return () => {
      cancelled = true;
    };
  }, [retainedImageIds, retainedImageKey, taskImageCoordinator]);
  const sessionUserId = session?.user?.id;
  useEffect(() => {
    if (!sessionUserId) {
      taskImageCoordinator.setForeground(false);
      return;
    }

    void authStorageReady.then(() => taskImageCoordinator.reconcileOnForeground());
    const subscription = AppState.addEventListener("change", (nextState) => {
      const isForeground = nextState === "active";
      taskImageCoordinator.setForeground(isForeground);
      if (isForeground) {
        void authStorageReady.then(() => taskImageCoordinator.reconcileOnForeground());
      }
    });
    return () => {
      subscription.remove();
      taskImageCoordinator.suspendAllUploads();
      taskImageCoordinator.dispose();
    };
  }, [sessionUserId, taskImageCoordinator]);
  useEffect(() => {
    for (const task of workspaceTaskCorpus) {
      const activeImages = task.imageCollection?.active;
      if (!activeImages?.length) continue;
      taskImageCoordinator.associateTaskImageOrder(
        String(task._id),
        [...activeImages]
          .sort((left, right) => left.position - right.position)
          .map((image) => image.taskImageId)
      );
    }
  }, [taskImageCoordinator, workspaceTaskCorpus]);
  // Images from a local workspace that moved to the cloud (imageMove.ts).
  // Each goes through the same steps as a photo the user adds to a Task.
  const addMovedImage = useCallback<AddMovedImage>(
    async (cloudTaskId, image) => {
      const taskId = cloudTaskId as Id<"tasks">;
      const collection = await convex.query(api.taskImages.getTaskImageCollection, { taskId });
      const slots = MAX_TASK_IMAGE_COUNT - collection.active.length;
      if (slots <= 0) return "gone";
      const selectedUploadIds = await taskImageCoordinator.select("photos", slots, {
        kind: "photos",
        uri: image.uri,
        previewUri: image.uri,
      });
      const selection = new Set(selectedUploadIds);
      const views = taskImageCoordinator.getViewStates().filter((view) => selection.has(view.uploadId));
      const ready = views.filter((view) => view.state === "pending").map((view) => view.uploadId);
      if (ready.length === 0) {
        taskImageCoordinator.discardUploads(views.map((view) => view.uploadId));
        throw new Error(taskImageCoordinator.getLastError() ?? "image_not_prepared");
      }
      const result = await addTaskImagesMutation({
        taskId,
        imageInputs: ready.map((uploadId) => (image.caption ? { uploadId, caption: image.caption } : { uploadId })),
        expectedRevision: collection.revision,
      });
      if (result.stale) {
        taskImageCoordinator.discardUploads(ready);
        throw new Error("image_collection_changed");
      }
      taskImageCoordinator.associateUploadsWithTask(cloudTaskId, ready);
      taskImageCoordinator.associateTaskImageOrder(
        cloudTaskId,
        result.active.map((active) => active.taskImageId),
      );
      void taskImageCoordinator.beginUploadAfterSave();
      taskImageCoordinator.clearAfterSaveAndStay(selectedUploadIds);
      return "added";
    },
    [addTaskImagesMutation, convex, taskImageCoordinator],
  );
  const imageMoveReady = cloudFeatures && Boolean(sessionUserId) && isDataBootstrapReady;
  useEffect(() => {
    if (!imageMoveReady) return;
    const drain = () => {
      void authStorageReady
        .then(() => runImageMove(addMovedImage, imageMoveFiles, asyncStorageImageMoveStore))
        .then((added) => {
          if (added > 0) mobileLogger.info("local_sync_images_moved", { added });
        })
        .catch((error: unknown) => {
          mobileLogger.warn("local_sync_images_failed", { errorType: classifyError(error) });
        });
    };
    drain();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") drain();
    });
    return () => subscription.remove();
  }, [addMovedImage, imageMoveReady]);
  const [overduePreviewEnabled, setOverduePreviewEnabled] = useState(false);
  const overduePreviewData = useStoreQuery(
    api.overdueReflow.preview,
    session && overduePreviewEnabled ? { today } : "skip"
  );

  useConvexGoalsSync(Boolean(session) && (isKairoActive || activeTab === "goals" || activeTab === "insights"));
  const { setGoalLink, clearAll: clearAllGoals } = useGoalMutations();

  // ── Derived data ────────────────────────────────────────────────────

  const goalLinks = useGoalLinks();
  const { goals } = useGoals();
  const taskGoalNames = useMemo(() => {
    const goalById = new Map(goals.map((g) => [g.id, g.text]));
    const out = new Map<string, string>();
    for (const [taskId, goalId] of Object.entries(goalLinks)) {
      const name = goalById.get(goalId);
      if (name) out.set(taskId, name);
    }
    return out;
  }, [goalLinks, goals]);
  const kairoInboxTasks = useMemo(
    () => kairoTasks.filter(isTaskInInbox),
    [kairoTasks]
  );
  const tabBarBottomPadding = Math.max(insets.bottom, spacing.md);
  const tabBarHeight = 62 + tabBarBottomPadding;

  const reminderTasks = useMemo(() => [...inboxTasks, ...scheduledTasks], [inboxTasks, scheduledTasks]);
  const shouldSyncReminders = Boolean(session) && notificationsEnabled && !isInboxLoading && !isTimelineLoading;
  useReminderSync(
    reminderTasks,
    prefs,
    shouldSyncReminders,
  );

  const handleSignOut = useCallback(async () => {
    setSelectedCompletedTask(null);
    setIsSettingsModalOpen(false);
    await clearSnapshot();
    await clearHomeWidgets();
    await googleSignOut();
    // Back to the sign-in screen, which offers both ways in again.
    await setWorkspaceMode(null);
  }, [clearSnapshot, googleSignOut, setIsSettingsModalOpen]);

  // Cloud access. Ungated on the server, so an account the server turns away
  // can still read its state here. Unknown reads as allowed: a cloud user's
  // startup never waits on it.
  const accessState = useStoreQuery(
    api.users.getAccessState,
    session?.kind === "cloud" && cloudFeatures && isAuthStorageReady ? {} : "skip"
  );
  const cloudAccessBlocked = isCloudAccessBlocked(accessState);
  const requestCloudAccessMutation = useStoreMutation(api.users.requestCloudAccess);
  const [isAskingForAccess, setIsAskingForAccess] = useState(false);
  const handleAskForAccess = useCallback(async () => {
    setIsAskingForAccess(true);
    try {
      await requestCloudAccessMutation({});
      mobileLogger.info("cloud_access_requested", { from: "cloud_gate" });
    } catch (error) {
      mobileLogger.warn("cloud_access_request_failed", { errorType: classifyError(error) });
      showToast({ kind: "error", message: "That didn't go through. Try again." });
    } finally {
      setIsAskingForAccess(false);
    }
  }, [requestCloudAccessMutation, showToast]);
  const handleUseOnPhoneInstead = useCallback(async () => {
    const accepted = await confirm({
      title: "Use Pravah on this phone?",
      message:
        "This signs you out. Tasks and Goals stay only on this phone. You can ask to sync later from Settings → Account.",
      confirmLabel: "Use on this phone",
    });
    if (!accepted) return;
    mobileLogger.info("workspace_mode_chosen", { mode: "local", from: "cloud_gate" });
    await handleSignOut();
    await setWorkspaceMode("local");
  }, [confirm, handleSignOut]);
  // Approval arrives live. A first sign-in whose bootstrap the server turned
  // away runs it again.
  const wasAccessBlockedRef = useRef(false);
  useEffect(() => {
    if (cloudAccessBlocked) {
      wasAccessBlockedRef.current = true;
      return;
    }
    if (!wasAccessBlockedRef.current) return;
    wasAccessBlockedRef.current = false;
    if (bootstrapError) retryBootstrap();
  }, [bootstrapError, cloudAccessBlocked, retryBootstrap]);

  const handleWipeLocalData = useCallback(async () => {
    if (session?.kind !== "cloud") {
      // A local workspace has no account, except the one a sync request
      // signed in with. Sign it out before the wipe forgets the request, so
      // nothing is left that could boot into the cloud.
      const { syncRequestDeps } = await import("./src/lib/syncRequestCloud");
      await cancelSyncRequest(syncRequestDeps).catch(() => undefined);
    }
    const { wipeLocalAppData } = await import("./src/lib/dataReset");
    await wipeLocalAppData();
    clearAllGoals();
    resetPreferencesStore();
    setSelectedCompletedTask(null);
    setIsSettingsModalOpen(false);
    await clearSnapshot();
    await clearHomeWidgets();
    if (session?.kind === "cloud") await googleSignOut();
    resetSyncRequest();
    // The wipe removed the stored mode, so this tree unmounts for the sign-in
    // screen. A closed local store reads as loading until then.
    resetWorkspaceMode();
    await deleteLocalWorkspace();
  }, [clearAllGoals, clearSnapshot, googleSignOut, session?.kind, setIsSettingsModalOpen]);

  // Moves an approved local workspace to the cloud: uploads it, then remounts
  // the app on the cloud tree. Until the switch, nothing local changes, so a
  // failure leaves the workspace as it was and "Start sync" can run again.
  const [syncUpload, setSyncUpload] = useState<UploadProgress | null>(null);
  const handleStartSync = useCallback(async () => {
    const accepted = await confirm({
      title: "Move to the cloud?",
      message:
        "Your Tasks and Goals upload to your account, and Pravah keeps them in sync from then on. Images follow in the background. Link Gmail and Calendar again afterwards. Keep the app open until it finishes.",
      confirmLabel: "Start sync",
    });
    if (!accepted) return;
    setIsSettingsModalOpen(false);
    setSyncUpload({ done: 0, total: 0 });
    try {
      const [{ authedCloudClient, syncRequestDeps }, { exportLocalWorkspaceRef }, { uploadWorkspace }] =
        await Promise.all([
          import("./src/lib/syncRequestCloud"),
          import("./src/store/local/localUploadOverrides"),
          import("./src/lib/syncUpload"),
        ]);
      let client = await authedCloudClient();
      if (!client) {
        // The session from the request ended. Sign in again to continue.
        setSyncUpload(null);
        if (!(await syncRequestDeps.signIn())) return;
        setSyncUpload({ done: 0, total: 0 });
        client = await authedCloudClient();
        if (!client) throw new Error("Could not reach Pravah. Try again.");
      }
      const cloud = client;
      const { runtime } = await openLocalWorkspace();
      const workspace = await runtime.query(exportLocalWorkspaceRef, {});
      const cloudIds = await uploadWorkspace(
        workspace,
        (batch) => cloud.mutation(api.localImport.importBatch, batch),
        setSyncUpload,
      );
      // Images upload from the cloud workspace, after the switch.
      const heldImages = await stageImageMove(workspace.images, cloudIds, imageMoveFiles, asyncStorageImageMoveStore);
      mobileLogger.info("local_sync_uploaded", {
        goals: workspace.goals.length,
        tasks: workspace.tasks.length,
        goalLinks: workspace.goalLinks.length,
        images: workspace.images.length,
        heldImages,
      });

      // The switch. Reminders, the snapshot and widgets name local task ids;
      // the cloud workspace rebuilds them. The SQLite file stays on the phone
      // as a rollback copy until a later release removes it.
      const { cancelAllRemindersAsync } = await import("./src/lib/syncReminders");
      await cancelAllRemindersAsync().catch(() => undefined);
      await clearSnapshot();
      await clearHomeWidgets();
      await completeSyncRequest();
      await setWorkspaceMode("cloud");
      await closeLocalWorkspace();
    } catch (error) {
      setSyncUpload(null);
      const notApproved = isCloudAccessRequired(error);
      mobileLogger.warn("local_sync_upload_failed", { errorType: classifyError(error), notApproved });
      showToast({
        kind: "error",
        message: notApproved
          ? "This account is not approved for sync."
          : "Sync stopped before it finished. Nothing on this phone changed. Try again.",
      });
    }
  }, [clearSnapshot, confirm, setIsSettingsModalOpen, showToast]);

  const handleExportTasks = useCallback(async () => {
    if (!session || !hasLiveWorkspaceData || shouldUseWorkspaceSnapshot) {
      showToast({
        kind: "error",
        message: "Reconnect to export current Task metadata.",
      });
      return;
    }
    try {
      await authStorageReady;
      const payload = await buildTaskMetadataExport({
        tasks: [...displayInboxTasks, ...displayScheduledTasks, ...displayCompletedTasks],
        loadImageCollection: (taskId) =>
          convex.query(api.taskImages.getTaskImageCollection, { taskId }),
      });
      await Share.share({ message: JSON.stringify(payload, null, 2) });
    } catch {
      showToast({ kind: "error", message: "Could not share tasks export." });
    }
  }, [
    convex,
    displayCompletedTasks,
    displayInboxTasks,
    displayScheduledTasks,
    hasLiveWorkspaceData,
    session,
    shouldUseWorkspaceSnapshot,
    showToast,
  ]);

  const handleShareDiagnostics = useCallback(async () => {
    try {
      const path = await shareDiagnosticsBundle();
      mobileLogger.info("diagnostics_shared", { path });
      showToast({ kind: "info", message: "Diagnostics exported." });
    } catch (error) {
      mobileLogger.error("diagnostics_share_failed", {
        errorType: classifyError(error),
      });
      showToast({ kind: "error", message: "Could not export diagnostics." });
    }
  }, [showToast]);

  // ── Effects ─────────────────────────────────────────────────────────

  useEffect(() => {
    mobileLogger.info("launch_gate_start");
    return () => {
      void shutdownDiagnostics();
    };
  }, []);

  // Restoring persisted diagnostics JSON-parses up to 20MB on the JS thread,
  // so wait until the launch path has settled (workspace ready, or signed
  // out) before paying that cost. Events logged earlier are held in the
  // in-memory buffer and persist on the first flush after init.
  const launchSettled = session
    ? isDataBootstrapReady || Boolean(bootstrapError)
    : !sessionLoading;
  useEffect(() => {
    if (!launchSettled) return;
    void initializeDiagnostics();
  }, [launchSettled]);

  useEffect(() => {
    if (sessionLoading) {
      mobileLogger.info("session_query_start");
    }
  }, [sessionLoading]);

  // Keyed on a derived boolean, not the session object: better-auth replaces
  // the session identity when the cached session is confirmed server-side,
  // which double-logged session_ready on every warm restart.
  const sessionAvailable = Boolean(session);
  useEffect(() => {
    if (sessionAvailable) {
      mobileLogger.info("session_ready");
      return;
    }
    if (!sessionLoading) {
      mobileLogger.info("session_absent");
    }
  }, [sessionAvailable, sessionLoading]);

  useEffect(() => {
    if (!preferencesReady) return;
    if (didApplyStartupTabRef.current) return;
    didApplyStartupTabRef.current = true;
    if (didManuallyChangeTabRef.current) return;

    const startupTab = resolveStartupTab(prefs.tabOrder);
    if (startupTab !== activeTab) {
      setActiveTab(startupTab);
    }
  }, [activeTab, preferencesReady, prefs.tabOrder, setActiveTab]);

  useEffect(() => {
    if (sessionLoading || session) return;
    void clearSnapshot();
  }, [clearSnapshot, session, sessionLoading]);

  useEffect(() => {
    setDiagnosticScreen(session ? activeTab : "auth");
    mobileLogger.info("screen_changed", {
      screen: session ? activeTab : "auth",
      sessionReady: Boolean(session),
    });
  }, [activeTab, session]);

  useEffect(() => {
    if (!showDiagnostics) return;
    let active = true;
    void getDiagnosticsSnapshot().then((events) => {
      if (!active) return;
      setDiagnosticEvents(events);
    });
    return () => {
      active = false;
    };
  }, [showDiagnostics]);

  useEffect(() => {
    if (!session) return;
    if (!isDataBootstrapReady) return;
    if (isActiveListLoading || isBootShellLoading || shouldUseWorkspaceSnapshot || sessionLoading) return;
    if (!didMarkInteractiveRef.current) {
      didMarkInteractiveRef.current = true;
      markInteractive();
    }
    mobileLogger.info("app_interactive_ready", {
      inboxCount: displayInboxTasks.length,
      timelineCount: displayScheduledTasks.length,
      completedCount: displayCompletedTasks.length,
    });
  }, [
    displayCompletedTasks.length,
    displayInboxTasks.length,
    displayScheduledTasks.length,
    isActiveListLoading,
    isBootShellLoading,
    isDataBootstrapReady,
    markInteractive,
    session,
    sessionLoading,
    shouldUseWorkspaceSnapshot,
  ]);

  useEffect(() => {
    if (session || sessionLoading || didMarkInteractiveRef.current) return;
    didMarkInteractiveRef.current = true;
    markInteractive();
  }, [markInteractive, session, sessionLoading]);

  useEffect(() => {
    if (!session) return;
    mobileLogger.debug("tab_render_start", { tab: activeTab });
  }, [activeTab, session]);

  useEffect(() => {
    if (!session || !isDataBootstrapReady || !isAllTasksReady) return;
    mobileLogger.info("tab_interactive_ready", { tab: activeTab });
  }, [activeTab, isAllTasksReady, isDataBootstrapReady, session]);

  useEffect(() => {
    if (!session || !isDataBootstrapReady || !isAllTasksReady) return;
    if (hasLoggedPostLoginRef.current) return;
    hasLoggedPostLoginRef.current = true;
    mobileLogger.info("post_login_nav_done", {
      landingTab: activeTab,
      pendingMutations,
    });
  }, [activeTab, isAllTasksReady, isDataBootstrapReady, pendingMutations, session]);

  // ── Toast / retry ───────────────────────────────────────────────────

  const bulkSoftDeleteInboxTasksMutation = useStoreMutation(api.tasks.bulkSoftDeleteInboxTasks);

  const runRetryPayload = useCallback(
    async (payload: RetryPayload) => {
      switch (payload.type) {
        case "addTask": {
          const retriedId = await addTaskMutation({
            idempotencyKey: payload.idempotencyKey,
            title: payload.title,
            description: payload.description,
            deadline: payload.deadline,
            time: payload.time,
            priority: payload.priority,
          });
          if (payload.goalId && retriedId) {
            setGoalLink(String(retriedId), payload.goalId);
          }
          return;
        }
        case "updateTask": {
          await updateTaskMutation({
            taskId: payload.taskId,
            title: payload.title,
            description: payload.description,
            deadline: payload.deadline,
            time: payload.time,
            priority: payload.priority,
          });
          return;
        }
        case "completeTask": {
          await completeTaskMutation({ taskId: payload.taskId });
          return;
        }
        case "completeTasks": {
          await Promise.all(
            payload.taskIds.map((taskId) => completeTaskMutation({ taskId }))
          );
          return;
        }
        case "deleteInboxTasks": {
          await bulkSoftDeleteInboxTasksMutation({ taskIds: payload.taskIds });
          return;
        }
        case "moveTask": {
          await moveTaskMutation({ taskId: payload.taskId, targetDate: payload.targetDate });
          return;
        }
        case "rescheduleTasks": {
          await rescheduleTasksMutation({ updates: payload.updates });
          return;
        }
        case "unscheduleTask": {
          await unscheduleTaskMutation({ taskId: payload.taskId });
          return;
        }
        case "reopenTask": {
          await reopenTaskMutation({ taskId: payload.taskId });
          return;
        }
      }
    },
    [
      addTaskMutation,
      updateTaskMutation,
      completeTaskMutation,
      bulkSoftDeleteInboxTasksMutation,
      moveTaskMutation,
      unscheduleTaskMutation,
      rescheduleTasksMutation,
      reopenTaskMutation,
      setGoalLink,
    ]
  );

  const { retryQueue, enqueueRetry, retryQueuedMutations } = useRetryQueue({
    runRetryPayload,
    onRetryComplete: (message) => showToast({ kind: "info", message }),
  });
  const retryQueueCount = retryQueue.length;

  useEffect(() => {
    if (!__DEV__) return;
    const now = Date.now();
    if (now - lastListStateLogMsRef.current < 1500) return;
    lastListStateLogMsRef.current = now;
    mobileLogger.debug("list_state", {
      activeTab,
      inboxCount: displayInboxCount,
      timelineCount: displayScheduledTasks.length,
      completedCount: displayCompletedCount,
      pendingMutations,
      retryQueueCount: retryQueue.length,
      usingSnapshot: shouldUseWorkspaceSnapshot,
    });
  }, [
    activeTab,
    displayCompletedCount,
    displayInboxCount,
    displayScheduledTasks.length,
    pendingMutations,
    retryQueue.length,
    shouldUseWorkspaceSnapshot,
  ]);

  const {
    markDone,
    sendToInbox,
    reopenTask,
    deleteTask,
    handleSaveEdits,
    scheduleToDate,
    scheduleManyToDate,
    markManyDone,
    deleteInboxTasks,
  } = useTaskMutations({
    serverTasks: activeServerTasks,
    setOptimisticTasks,
    setPendingMutations,
    enqueueRetry,
    showToast,
    today,
    hasPriorityBoundaryViolation,
    onTaskDeletionStarted: (taskId) => taskImageCoordinator.pauseTaskUploads(taskId),
    onTaskRestored: (taskId) => taskImageCoordinator.resumeTaskUploads(taskId),
  });

  const softDeleteTaskWithImagePause = useCallback(
    async ({ taskId }: { taskId: Id<"tasks"> }) => {
      taskImageCoordinator.pauseTaskUploads(String(taskId));
      try {
        await softDeleteTaskMutation({ taskId });
      } catch (error) {
        await taskImageCoordinator.resumeTaskUploads(String(taskId));
        throw error;
      }
    },
    [softDeleteTaskMutation, taskImageCoordinator]
  );
  const restoreTaskWithImageResume = useCallback(
    async ({ taskId }: { taskId: Id<"tasks"> }) => {
      await restoreTaskMutation({ taskId });
      await taskImageCoordinator.resumeTaskUploads(String(taskId));
    },
    [restoreTaskMutation, taskImageCoordinator]
  );
  const deleteTaskWithImagePause = useCallback(
    (taskId: Id<"tasks">) => {
      deleteTask(taskId);
    },
    [deleteTask]
  );

  const bulkCreateTasksMutation = useStoreMutation(api.tasks.bulkCreateTasks);
  const undoBulkCreateTasksMutation = useStoreMutation(api.tasks.undoBulkCreateTasks);

  const handleBulkAddTasks = useCallback(
    async (tasks: BulkTaskInput[]) => {
      const actionId = createActionId("bulk-add");
      try {
        const result = await bulkCreateTasksMutation({
          idempotencyKey: actionId,
          tasks,
        });
        feedback.captureSaved();
        showToast({
          kind: "info",
          message: `${result.taskIds.length} tasks created`,
          durationMs: 10_000,
          action: {
            label: "Undo",
            run: () => {
              void undoBulkCreateTasksMutation({ taskIds: result.taskIds })
                .then(() => showToast({ kind: "info", message: "Bulk creation undone" }))
                .catch(() => showToast({ kind: "error", message: "Could not undo bulk creation" }));
            },
          },
        });
        mobileLogger.info("bulk_task_capture_succeeded", {
          actionId,
          taskCount: result.taskIds.length,
        });
        return true;
      } catch (error) {
        showToast({ kind: "error", message: "Could not create tasks. Nothing was added." });
        mobileLogger.error("bulk_task_capture_failed", {
          actionId,
          taskCount: tasks.length,
          errorType: classifyError(error),
        });
        feedback.error();
        return false;
      }
    },
    [bulkCreateTasksMutation, showToast, undoBulkCreateTasksMutation],
  );

  const {
    isOverdueSheetOpen,
    overdueBuckets,
    previewGroups,
    selectedPreview,
    applyDeadline,
    rescheduleAll,
    openOverdue,
    closeOverdue,
    openPreview,
    closePreview,
    setApplyDeadline,
    confirmPreview,
    applySuggestedPreview,
    handleManualTriage,
    applyManualTriageChanges,
  } = useOverdueTriageController({
    previewData: overduePreviewData,
    today,
    tomorrow,
    weekEnd,
    applyReflowMutation: applyOverdueReflowMutation,
    undoReflowMutation: undoOverdueReflowMutation,
    moveTaskMutation,
    softDeleteTaskMutation: softDeleteTaskWithImagePause,
    restoreTaskMutation: restoreTaskWithImageResume,
    showToast,
    enqueueRetry,
    onOpenChange: setOverduePreviewEnabled,
  });

  // ── Add task handler (from sheet) ───────────────────────────────────

  const handleAddTask = useCallback(
    async (data: {
      title: string;
      description?: string;
      deadline?: string;
      time?: string;
      priority?: "p1" | "p2" | "p3";
      goalId?: string;
      imageUploadId?: string;
      imageUploadIds?: string[];
      imageInputs?: Array<{ uploadId: string; caption?: string }>;
    }) => {
      const actionId = createActionId("add");
      const startedAt = Date.now();
      mobileLogger.info("add_task_started", {
        actionId,
        hasDeadline: Boolean(data.deadline),
      });
      try {
        const newTaskId = await addTaskMutation({
          idempotencyKey: actionId,
          title: data.title,
          description: data.description,
          deadline: data.deadline,
          time: data.deadline ? data.time : undefined,
          priority: data.priority,
          ...(data.imageInputs?.length
            ? { imageInputs: data.imageInputs }
            : data.imageUploadIds?.length
            ? { imageUploadIds: data.imageUploadIds }
            : data.imageUploadId
              ? { imageUploadId: data.imageUploadId }
              : {}),
        });
        const savedUploadIds = data.imageInputs?.map((image) => image.uploadId)
          ?? data.imageUploadIds
          ?? (data.imageUploadId ? [data.imageUploadId] : []);
        if (newTaskId && savedUploadIds.length > 0) {
          taskImageCoordinator.associateUploadsWithTask(String(newTaskId), savedUploadIds);
        }
        if (data.goalId && newTaskId) {
          setGoalLink(String(newTaskId), data.goalId);
        }
        feedback.captureSaved();
        mobileLogger.info("add_task_succeeded", { actionId, elapsedMs: Date.now() - startedAt });
        return true;
      } catch (error) {
        const isOffline = classifyError(error) === "network";
        const hasImages = Boolean(
          data.imageUploadId || data.imageUploadIds?.length || data.imageInputs?.length
        );
        if (isOffline && !hasImages) {
          enqueueRetry({
            label: `Add "${data.title}"`,
            payload: {
              type: "addTask",
              idempotencyKey: actionId,
              title: data.title,
              description: data.description,
              deadline: data.deadline,
              time: data.deadline ? data.time : undefined,
              priority: data.priority,
              goalId: data.goalId,
            },
          });
          showToast({ kind: "error", message: "Offline. Task queued for retry." });
        } else {
          showToast({
            kind: "error",
            message: hasImages
              ? "Could not save task image. Please try again."
              : "Could not add task. Please try again.",
          });
        }
        mobileLogger.error("add_task_failed", {
          actionId,
          elapsedMs: Date.now() - startedAt,
          errorType: classifyError(error),
          queuedForRetry: isOffline && !hasImages,
        });
        feedback.error();
        return false;
      }
    },
    [addTaskMutation, enqueueRetry, setGoalLink, showToast, taskImageCoordinator]
  );

  const handleRefresh = async () => {
    if (!session || isRefreshing) return;
    const actionId = createActionId("refresh");
    const startedAt = Date.now();
    mobileLogger.info("refresh_started", { actionId, retryQueueCount: retryQueue.length });
    setIsRefreshing(true);
    try {
      // Convex subscriptions are already live; no manual re-fetch is needed.
      // Pull-to-refresh flushes the offline retry queue so any pending changes
      // are sent as soon as the user is back online.
      if (retryQueue.length) {
        await retryQueuedMutations();
      } else {
        showToast({ kind: "info", message: "Up to date" });
      }
      mobileLogger.info("refresh_succeeded", { actionId, elapsedMs: Date.now() - startedAt });
    } catch (error) {
      showToast({ kind: "error", message: "Could not sync pending changes. Check connection." });
      mobileLogger.error("refresh_failed", {
        actionId,
        elapsedMs: Date.now() - startedAt,
        errorType: classifyError(error),
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleEditTask = useCallback(
    (task: MobileTask) => editTaskSheetRef.current?.open(task),
    []
  );

  const openCompletedTaskDetail = useCallback((task: MobileTask) => {
    setSelectedCompletedTask(task);
  }, []);

  const closeCompletedTaskDetail = useCallback(() => {
    setSelectedCompletedTask(null);
  }, []);

  const viewLinkedGoalFromCompletedTask = useCallback(() => {
    if (!selectedCompletedTask) return;
    const goalId = goalLinks[String(selectedCompletedTask._id)];
    if (!goalId) return;
    setSelectedCompletedTask(null);
    setFocusGoalId(goalId);
    didManuallyChangeTabRef.current = true;
    setActiveTab("goals");
  }, [goalLinks, selectedCompletedTask, setActiveTab]);

  // Settings/sign-out are session-level affordances and must remain reachable
  // even while we're still rendering a workspace snapshot or boot shell.
  const canOpenSession = Boolean(session) && !sessionLoading;
  // Task-level mutations must wait for the active tab's live data. Acting
  // against snapshot/boot rows would seed optimistic state from empty server
  // arrays and visibly collapse the list before the live queries hydrate, but
  // gating on global readiness would also suppress actions on a tab whose
  // query has already resolved (e.g. Inbox is loaded but Timeline is still
  // hydrating) — making interactive-looking rows silently no-op.
  const canUseWorkspaceActions =
    canOpenSession && !isActiveListLoading && !shouldUseWorkspaceSnapshot;

  // Home-screen widget taps arrive as pravah:// links. Returning false keeps
  // a link waiting until the live workspace can act on it.
  const handleWidgetLink = useCallback(
    (target: WidgetLinkTarget): boolean => {
      if (!canUseWorkspaceActions) return false;
      if (target.kind === "inbox") {
        handleTabChange("inbox");
        return true;
      }
      handleTabChange("timeline");
      if (target.kind === "capture") {
        addTaskSheetRef.current?.open();
        return true;
      }
      if (target.kind === "task") {
        const task = workspaceTaskCorpus.find((candidate) => String(candidate._id) === target.taskId);
        if (task && task.completedAt !== undefined) setSelectedCompletedTask(task);
        else if (task) handleEditTask(task);
      }
      return true;
    },
    [canUseWorkspaceActions, handleEditTask, handleTabChange, workspaceTaskCorpus],
  );
  useWidgetDeepLinks(handleWidgetLink);
  useGoogleLinkReturn(showToast);

  const openSettingsModal = useCallback(() => {
    if (!canOpenSession) return;
    mobileLogger.info("settings_modal_opened");
    setIsSettingsModalOpen(true);
  }, [canOpenSession, setIsSettingsModalOpen]);

  const openKairo = useCallback(() => {
    if (!canUseWorkspaceActions) return;
    mobileLogger.info("kairo_opened");
    setIsKairoActive(true);
  }, [canUseWorkspaceActions, setIsKairoActive]);

  const closeKairo = useCallback(() => {
    mobileLogger.info("kairo_closed");
    setIsKairoActive(false);
  }, [setIsKairoActive]);

  // Android hardware back: close the topmost overlay (sheet/modal) instead
  // of letting the OS exit the app. Without this, BACK from an open Capture
  // sheet would dismiss the sheet *and* pop the activity, sending the user
  // straight to the launcher.
  //
  // Kairo is absent on purpose. It's a full-screen Modal, which on Android is
  // its own window: it consumes the back key and routes it to its own
  // `onRequestClose`, which unwinds history → chat → close. This handler never
  // sees the press while the page is up, so guessing at Kairo state here would
  // only be a second, wrong source of truth.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (selectedCompletedTask) {
        setSelectedCompletedTask(null);
        return true;
      }
      if (isEditSheetOpen) {
        editTaskSheetRef.current?.close();
        return true;
      }
      if (isAddSheetOpen) {
        const addSheet = addTaskSheetRef.current;
        if (addSheet?.hasDraftChanges()) {
          addSheet.dismissKeyboard();
          return true;
        }
        addSheet?.close();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [isAddSheetOpen, isEditSheetOpen, selectedCompletedTask]);

  const renderProgressCompletedTaskItem = useCallback(
    ({ item }: { item: MobileTask }) => (
      <TaskCard
        task={item}
        onDone={canUseWorkspaceActions ? markDone : () => undefined}
        onEdit={canUseWorkspaceActions ? openCompletedTaskDetail : () => undefined}
        linkedGoalName={taskGoalNames.get(String(item._id))}
        hideCompletionControl
        resolveTaskImage={resolveTaskImage}
      />
    ),
    [
      canUseWorkspaceActions,
      markDone,
      openCompletedTaskDetail,
      resolveTaskImage,
      taskGoalNames,
    ]
  );

  // ── Loading / Auth screens ──────────────────────────────────────────

  if (sessionLoading && !hasCachedSessionHint) {
    return <BootScreen />;
  }

  if (isSigningOut) {
    return <BootScreen title="Signing out" detail="Clearing your session on this device." />;
  }

  if (mobileRelease.isBelowMinimumRuntime) {
    return (
      <BootScreen
        title="App update required"
        detail="This build is no longer compatible. Install the latest Pravah APK to continue."
      />
    );
  }

  if (session?.kind === "cloud" && cloudAccessBlocked) {
    const requested = accessState?.state === "pending";
    return (
      <BootScreen
        title={requested ? "Access pending" : "Cloud access needed"}
        detail={
          requested
            ? "Your request is in. Pravah opens your workspace as soon as it is approved."
            : "Pravah's cloud is invite-only for now. Ask for access, or keep your tasks on this phone without an account."
        }
        actionLabel={requested ? "Use on this phone instead" : isAskingForAccess ? "Asking…" : "Ask for access"}
        onActionPress={
          requested
            ? () => void handleUseOnPhoneInstead()
            : () => {
                if (!isAskingForAccess) void handleAskForAccess();
              }
        }
        secondaryActionLabel={requested ? "Sign out" : "Use on this phone instead"}
        onSecondaryActionPress={requested ? () => void handleSignOut() : () => void handleUseOnPhoneInstead()}
        footnote={null}
      />
    );
  }

  if (!session && !shouldRenderOptimisticShell) {
    return (
      <MobileAuthScreen
        canGoogleSignIn={canGoogleSignIn}
        isSigningIn={isSigningIn || isSigningOut}
        onGoogleSignIn={() => void handleGoogleSignIn()}
        onUseWithoutAccount={() => void handleUseWithoutAccount()}
        onOpenDiagnostics={() => void handleShareDiagnostics()}
      />
    );
  }

  if (session && bootstrapError) {
    return (
      <BootScreen
        title="Could not load your workspace"
        detail={bootstrapError}
        actionLabel="Retry"
        onActionPress={retryBootstrap}
      />
    );
  }

  // ── Header copy ─────────────────────────────────────────────────────
  // Subtitle format is uppercase mono with a leading-zero count to read like
  // a log line, never a count badge. Completed tab has no count to avoid
  // making "graveyard size" feel like a metric.

  const headerViewName =
    activeTab === "timeline"
      ? "Timeline"
      : activeTab === "insights"
        ? "Progress"
        : activeTab === "goals"
          ? "Goals"
          : "Inbox";

  const padCount = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  // Timeline no longer wears an overdue/upcoming counts line — overdue lives on
  // its own card/doorway; counts wrapped to two lines and stole header height.
  // Loading status ("Opening your timeline", "Syncing…") is not shown here: the
  // skeleton already says it, and a line that appears and disappears under the
  // title made the header jump. The inbox count waits for live or snapshot data
  // so it never reads "0 to triage" while loading.
  const headerSubtitle =
    activeTab === "timeline"
      ? null
      : activeTab === "insights"
        ? "On-device snapshot"
        : activeTab === "goals"
          ? "Long horizon"
          : hasLiveWorkspaceData || shouldUseWorkspaceSnapshot
            ? `${padCount(displayInboxCount)} to triage`
            : null;

  // ── Main layout ─────────────────────────────────────────────────────

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={styles.container}>
      {mobileRelease.needsNativeUpgrade ? (
        <View style={styles.runtimeNotice}>
          <Text style={styles.runtimeNoticeText}>
            A newer APK is available for future updates.
          </Text>
        </View>
      ) : null}
      <StatusBar
        style={resolvedAppearance === "dark" ? "light" : "dark"}
      />

      {/* Web-parity grid vignette behind everything. */}
      <GridBackground />

      <View style={styles.chrome}>
      {/* Compact header: brand mark + view name on one line (the mark already
          says "Pravah"; no caps label needed), subtitle tucked beneath.
          Top inset comes from SafeAreaView — do not re-apply insets.top here. */}
      {!isGoalDetailOpen ? <View style={styles.header} onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}>
        <View style={styles.headerMain}>
          <View style={styles.titleLockup}>
            <BrandMark size={28} />
            <View style={styles.titleTextBlock}>
              <Text style={styles.headerTitle}>{headerViewName}</Text>
              {headerSubtitle ? (
                <Text style={styles.headerSubtitle}>{headerSubtitle}</Text>
              ) : null}
            </View>
          </View>
          <View style={styles.headerLinks}>
            {__DEV__ ? (
              <Pressable
                onPress={() => setShowDiagnostics((prev) => !prev)}
                style={({ pressed }) => [styles.diagLinkWrap, pressed && styles.pressed]}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Toggle diagnostics"
              >
                <Text style={styles.diagLinkText}>DIAG</Text>
              </Pressable>
            ) : null}
            {activeTab === "timeline" ? <TimelineLayoutToggle /> : null}
            <Pressable
              onPress={openKairo}
              disabled={!canUseWorkspaceActions}
              style={({ pressed }) => [styles.kairoChip, pressed && styles.pressed]}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Open Kairo"
            >
              <KairoMarkIcon width={20} height={20} color={colors.textMuted} />
            </Pressable>
            <Pressable
              onPress={openSettingsModal}
              disabled={!canOpenSession}
              style={({ pressed }) => [styles.settingsLinkWrap, pressed && styles.pressed]}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Open settings"
            >
              <AppSettingsIcon width={20} height={20} color={colors.textMuted} />
            </Pressable>
          </View>
        </View>
      </View> : null}

      {cloudFeatures ? <TaskImageBudgetNotice status={taskImageBudgetStatus} /> : null}

      {/* Toast — floats over the content just under the header, so showing it
          never pushes the list down. */}
      {toast ? (
        <Animated.View
          entering={reducedMotion ? undefined : FadeIn.duration(200)}
          accessibilityLiveRegion={toast.kind === "error" ? "assertive" : "polite"}
          style={[
            styles.toastWrap,
            { top: isGoalDetailOpen ? spacing.sm : headerHeight + spacing.xs },
          ]}
        >
          <View
            style={[
              styles.toastCard,
              toast.kind === "error" ? styles.toastError : styles.toastInfo,
            ]}
          >
            {toast.kind === "error" ? (
              <AlertCircleIcon color={colors.error} size={18} />
            ) : (
              <InfoCircleIcon color={colors.accent} size={18} />
            )}
            <Text style={styles.toastText}>{toast.message}</Text>
            {toast.action ? (
              <Pressable
                onPress={() => {
                  dismissToast();
                  toast.action?.run();
                }}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel={toast.action.label}
                style={({ pressed }) => [styles.toastAction, pressed && { opacity: 0.6 }]}
              >
                <Text style={styles.toastActionText}>{toast.action.label}</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={dismissToast}
              hitSlop={14}
              accessibilityRole="button"
              accessibilityLabel="Dismiss notification"
              style={({ pressed }) => [styles.toastDismiss, pressed && { opacity: 0.6 }]}
            >
              <CloseIcon color={colors.textMuted} size={18} strokeWidth={1.9} />
            </Pressable>
          </View>
        </Animated.View>
      ) : null}

      {/* Retry banner — same left-rule pattern, tap target marked by a mono
          action word in copper rather than button chrome. */}
      {retryQueue.length > 0 ? (
        <Pressable
          onPress={() => void retryQueuedMutations()}
          accessibilityRole="button"
          accessibilityLabel={`${retryQueue.length} pending ${
            retryQueue.length === 1 ? "change" : "changes"
          }. Retry sync.`}
          style={({ pressed }) => [styles.retryBanner, pressed && { opacity: 0.6 }]}
        >
          <View style={styles.statusInline}>
            <SyncLoopIcon color={colors.accent} size={18} />
            <Text style={styles.retryBannerText}>
              {retryQueue.length} change{retryQueue.length === 1 ? "" : "s"} pending sync
            </Text>
          </View>
          <Text style={styles.retryBannerAction}>Retry</Text>
        </Pressable>
      ) : null}

      {/* Sync indicator — a mono log line, not a badge. */}
      {pendingMutations > 0 ? (
        <Text accessibilityLiveRegion="polite" style={styles.syncText}>Syncing</Text>
      ) : null}

      {visitedTabsRef.current.has("inbox") ? (
        <Animated.View
          entering={tabEnterAnimation}
          style={[styles.tabScreen, activeTab !== "inbox" && styles.tabHidden]}
        >
          <ScreenErrorBoundary screenName="Inbox">
            <InboxScreen
              tasks={activeTab === "inbox" ? visibleTasks : displayInboxTasks}
              isLoading={isInboxLoading || isBootShellLoading}
              isRefreshing={isRefreshing}
              tabBarHeight={tabBarHeight}
              onRefresh={handleRefresh}
              onCapture={() => canUseWorkspaceActions && addTaskSheetRef.current?.open()}
              onEditTask={handleEditTask}
              onScheduleToDate={scheduleToDate}
              onMarkManyDone={markManyDone}
              onDeleteMany={deleteInboxTasks}
              canAct={canUseWorkspaceActions}
            />
          </ScreenErrorBoundary>
        </Animated.View>
      ) : null}

      {visitedTabsRef.current.has("timeline") ? (
        <Animated.View
          style={[styles.tabScreen, activeTab !== "timeline" && styles.tabHidden]}
        >
          <ScreenErrorBoundary screenName="Timeline">
            <TimelineScreen
              sections={shouldUseWorkspaceSnapshot ? displayTimelineSections : timelineSections}
              today={today}
              tomorrow={tomorrow}
              isLoading={isActiveListLoading || isBootShellLoading}
              isRefreshing={isRefreshing}
              tabBarHeight={tabBarHeight}
              onRefresh={handleRefresh}
              onNeedLaterDates={hasLaterTimeline || isLaterTimelineLoading ? undefined : requestLaterDates}
              isLaterDatesLoading={isLaterTimelineLoading}
              overdueCount={isTimelineTriageReady ? displayOverdueCount : undefined}
              onOpenOverdue={canUseWorkspaceActions && isTimelineTriageReady ? openOverdue : undefined}
              onTriageOverdue={
                canUseWorkspaceActions && isTimelineTriageReady ? handleManualTriage : undefined
              }

              layout={prefs.timelineLayout}
              completedTasks={displayCompletedTasks}
              onCompleteTask={canUseWorkspaceActions ? markDone : undefined}
              onReopenTask={canUseWorkspaceActions ? reopenTask : undefined}
              onEditTask={canUseWorkspaceActions ? handleEditTask : undefined}
              getGoalName={(taskId) => taskGoalNames.get(taskId)}
              onScheduleMany={canUseWorkspaceActions ? scheduleManyToDate : undefined}
              onMarkManyDone={canUseWorkspaceActions ? markManyDone : undefined}
            />
          </ScreenErrorBoundary>
        </Animated.View>
      ) : null}

      {visitedTabsRef.current.has("goals") ? (
        <Animated.View
          entering={tabEnterAnimation}
          style={[styles.tabScreen, activeTab !== "goals" && styles.tabHidden]}
        >
          <ScreenErrorBoundary screenName="Goals">
            <GoalsScreen
              tabBarHeight={tabBarHeight}
              tasks={workspaceTaskCorpus}
              progressSummary={progressSummary?.ready ? progressSummary.progress : undefined}
              selectedGoalTasks={selectedGoalForTasks ? goalDetails.results.map(task => ({...task,
                imageCollection: imageCollections.get(String(task._id))})) : undefined}
              onSelectedGoalChange={setSelectedGoalForTasks}
              onLoadMoreGoalTasks={goalDetails.status === "CanLoadMore" ? () => goalDetails.loadMore(50) : undefined}
              isGoalDetailLoading={goalDetails.status === "LoadingFirstPage" || goalDetails.status === "LoadingMore"}
              isTaskDataLoading={isGoalsTaskDataLoading}
              onCreateGoal={
                canUseWorkspaceActions
                  ? () => addTaskSheetRef.current?.open("goal")
                  : undefined
              }
              onCreateTaskForGoal={
                canUseWorkspaceActions
                  ? (goalId) => addTaskSheetRef.current?.openForGoal(goalId)
                  : undefined
              }
              onOpenTask={canUseWorkspaceActions ? handleEditTask : undefined}
              onScheduleToDate={canUseWorkspaceActions ? scheduleToDate : undefined}
              onMarkManyDone={canUseWorkspaceActions ? markManyDone : undefined}
              focusGoalId={focusGoalId}
              onDetailVisibilityChange={setIsGoalDetailOpen}
            />
          </ScreenErrorBoundary>
        </Animated.View>
      ) : null}

      {visitedTabsRef.current.has("insights") ? (
        <Animated.View
          style={[styles.tabScreen, activeTab !== "insights" && styles.tabHidden]}
        >
          <ScreenErrorBoundary screenName="Progress">
            <InsightsScreen
              tasks={visibleProgressData?.tasks ?? EMPTY_TASKS}
              completedTasks={visibleProgressData?.completedTasks ?? EMPTY_TASKS}
              isLoading={!visibleProgressData}
              isRefreshing={isRefreshing}
              tabBarHeight={tabBarHeight}
              onRefresh={handleRefresh}
              renderCompletedTaskItem={renderProgressCompletedTaskItem}
            />
          </ScreenErrorBoundary>
        </Animated.View>
      ) : null}

      {/* Bottom tab bar \u2014 no counts; the header subtitle carries those. */}
      {!isGoalDetailOpen ? (
        <BottomTabBar
          active={activeTab}
          onChange={handleTabChange}
          onCapture={() => addTaskSheetRef.current?.open()}
          canCapture={canUseWorkspaceActions && !isAddSheetOpen && !isEditSheetOpen}
          bottomInset={tabBarBottomPadding}
          tabOrder={prefs.tabOrder}
        />
      ) : null}

      </View>

      {/* Bottom sheets */}
      <AddTaskSheet
        ref={addTaskSheetRef}
        onAdd={handleAddTask}
        onBulkAdd={handleBulkAddTasks}
        isValidDeadline={normalizeDeadlineInput}
        onSheetChange={setIsAddSheetOpen}
        taskImageCoordinator={taskImageCoordinator}
      />
      <EditTaskSheet
        ref={editTaskSheetRef}
        onSave={handleSaveEdits}
        isValidDeadline={normalizeDeadlineInput}
        onSheetChange={setIsEditSheetOpen}
        onComplete={markDone}
        onReopen={reopenTask}
        onScheduleToDate={scheduleToDate}
        onUnschedule={sendToInbox}
        onDelete={deleteTaskWithImagePause}
        resolveTaskImage={resolveTaskImage}
        imageCollections={imageCollections}
        taskImageCoordinator={taskImageCoordinator}
        onReorderTaskImages={({ taskId, orderedTaskImageIds, expectedRevision }) => {
          return reorderTaskImagesMutation({
            taskId,
            orderedTaskImageIds: orderedTaskImageIds as Id<"taskImages">[],
            expectedRevision,
          }).then((result) => {
            if (!result.stale) {
              taskImageCoordinator.associateTaskImageOrder(
                String(taskId),
                result.active.map((image) => image.taskImageId)
              );
            }
            return result;
          });
        }}
        onCaptionTaskImage={({ taskImageId, caption, expectedRevision }) => {
          return updateTaskImageCaptionMutation({
            taskImageId: taskImageId as Id<"taskImages">,
            caption,
            expectedRevision,
          });
        }}
        onRemoveTaskImage={({ taskId, taskImageId, orderedTaskImageIds, expectedRevision }) => {
          taskImageCoordinator.associateTaskImageOrder(String(taskId), orderedTaskImageIds);
          taskImageCoordinator.pauseTaskImageUpload(String(taskId), taskImageId);
          const resumeRemovedImage = () => {
            void Promise.resolve(
              taskImageCoordinator.resumeTaskImageUpload(String(taskId), taskImageId)
            ).catch(() => undefined);
          };
          return removeTaskImageMutation({
            taskImageId: taskImageId as Id<"taskImages">,
            expectedRevision,
          }).then((result) => {
            if (result.stale) resumeRemovedImage();
            return result;
          }).catch((error) => {
            resumeRemovedImage();
            throw error;
          });
        }}
        onRestoreTaskImage={({ taskId, taskImageId, replaceTaskImageId, expectedRevision }) => {
          return restoreTaskImageMutation({
            taskImageId: taskImageId as Id<"taskImages">,
            replaceTaskImageId: replaceTaskImageId as Id<"taskImages"> | undefined,
            expectedRevision,
          }).then((result) => {
            if (result.stale) return result;
            if (result.active) {
              taskImageCoordinator.associateTaskImageOrder(
                String(taskId),
                result.active.map((image) => image.taskImageId)
              );
            }
            if (replaceTaskImageId) {
              taskImageCoordinator.pauseTaskImageUpload(String(taskId), replaceTaskImageId);
            }
            void Promise.resolve(
              taskImageCoordinator.resumeTaskImageUpload(String(taskId), taskImageId)
            ).catch(() => undefined);
            return result;
          });
        }}
        onSelectTaskImage={({ taskId, expectedRevision, kind, source }) => {
          return (async () => {
            let selectedUploadIds: string[] = [];
            try {
              const existingCount = workspaceTaskCorpus.find((task) => String(task._id) === String(taskId))?.imageCollection?.active.length ?? 0;
              const availableSlots = Math.max(0, 5 - existingCount);
              selectedUploadIds = await taskImageCoordinator.select(kind, availableSlots, source);
              const selectionIds = new Set(selectedUploadIds);
              const newUploads = taskImageCoordinator
                .getViewStates()
                .filter((image) => selectionIds.has(image.uploadId));
              const selected = newUploads.filter((image) => image.state === "pending");
              taskImageCoordinator.discardUploads(
                newUploads.filter((image) => image.state === "failed").map((image) => image.uploadId),
              );
              if (selected.length === 0) {
                taskImageCoordinator.discardUploads(newUploads.map((image) => image.uploadId));
                const sourceError = taskImageCoordinator.getLastError();
                if (sourceError) showToast({ kind: "error", message: sourceError });
                return undefined;
              }
              const result = await addTaskImagesMutation({
                taskId,
                uploadIds: selected.map((image) => image.uploadId),
                expectedRevision,
              });
              if (result.stale) {
                taskImageCoordinator.discardUploads(selected.map((image) => image.uploadId));
                showToast({ kind: "error", message: "Task images changed. Please try again." });
                return result;
              }
              taskImageCoordinator.associateUploadsWithTask(
                String(taskId),
                selected.map((image) => image.uploadId),
              );
              taskImageCoordinator.associateTaskImageOrder(
                String(taskId),
                result.active.map((image) => image.taskImageId)
              );
              // Convex collections have no local previewUri. Merge from the
              // coordinator before clearAfterSaveAndStay drops visible uploads,
              // otherwise the edit filmstrip shows "Image ready" text only.
              const previewByTaskImageId = new Map(
                taskImageCoordinator
                  .getViewStates()
                  .flatMap((image) =>
                    image.taskImageId && image.previewUri
                      ? ([[image.taskImageId, image.previewUri]] as const)
                      : []
                  )
              );
              const active = result.active.map((image) => {
                const previewUri = previewByTaskImageId.get(image.taskImageId);
                return previewUri ? { ...image, previewUri } : image;
              });
              void taskImageCoordinator.beginUploadAfterSave();
              taskImageCoordinator.clearAfterSaveAndStay(selectedUploadIds);
              return { ...result, active, primary: active[0] };
            } catch {
              showToast({ kind: "error", message: "Could not add Task image. Please try again." });
              taskImageCoordinator.discardUploads(selectedUploadIds);
              return undefined;
            }
          })();
        }}
        onRetryTaskImage={async ({ taskId, taskImageId, onState, failure, attempt }) => {
          const emitState = (state: {
            taskImageId?: string;
            state: TaskImageRetryState["state"];
            previewUri?: string;
            caption?: string;
            progress?: number;
            failure?: TaskImageRetryState["failure"];
          }) => {
            if (state.taskImageId) {
              onState?.({ ...state, taskImageId: state.taskImageId });
            }
          };
          const result = await taskImageCoordinator.retryTaskImageUpload(
            String(taskId),
            taskImageId,
            emitState,
            failure,
            attempt,
          );
          return result?.taskImageId ? { ...result, taskImageId: result.taskImageId } : undefined;
        }}
        onSaveComplete={(undo, task, previousState) => {
          showToast({
            kind: "info",
            message: undo.message,
            action: {
              label: "Undo",
              run: () => {
                void handleSaveEdits({
                  taskId: task._id,
                  title: previousState.title,
                  description: previousState.description || undefined,
                  deadline: previousState.deadline || undefined,
                  time: previousState.time || undefined,
                  priority: previousState.priority,
                });
              },
            },
          });
        }}
      />

      <OverdueTriageSheet
        visible={isOverdueSheetOpen}
        totalOverdue={overdueBuckets.totalOverdue}
        groups={previewGroups}
        orphans={overdueBuckets.orphans}
        isLoading={overduePreviewEnabled && overduePreviewData === undefined}
        selectedPreview={selectedPreview}
        applyDeadline={applyDeadline}
        today={today}
        onClose={closeOverdue}
        onOpenPreview={openPreview}
        onClosePreview={closePreview}
        onSetApplyDeadline={setApplyDeadline}
        onConfirmPreview={confirmPreview}
        onApplySuggestedDates={applySuggestedPreview}
        onRescheduleAllGoals={previewGroups.length > 1 ? rescheduleAll : undefined}
        onApplyChanges={applyManualTriageChanges}
      />

      {/* Kairo is a full-screen page in its own modal window, so it needs no
          dimming, no backdrop, and no pointer-events guard on the chrome
          behind it. Visibility is driven straight off isKairoActive. */}
      <Kairo
        tasks={kairoTasks}
        inboxTasks={kairoInboxTasks}
        isAllTasksReady={isAllTasksReady}
        visible={isKairoActive}
        onClose={closeKairo}
        onOpenSettings={openSettingsModal}
      />

      <SettingsSheet
        visible={isSettingsModalOpen}
        isAuthenticated={Boolean(session)}
        accountEmail={session?.user.email ?? undefined}
        notificationPermissionState={notificationPermissionState}
        notificationsEnabled={notificationsEnabled}
        isNotificationsBusy={isNotificationsBusy}
        onClose={() => setIsSettingsModalOpen(false)}
        onRequestNotificationsAccess={() => void requestNotificationsAccess()}
        onSendTestNotification={() => void sendTestNotification()}
        onSignOut={() => void handleSignOut()}
        onExportTasks={() => void handleExportTasks()}
        onExportDiagnostics={() => void handleShareDiagnostics()}
        onWipeLocalData={handleWipeLocalData}
        onStartSync={() => void handleStartSync()}
        showToast={showToast}
      />
      <Modal visible={syncUpload !== null} animationType="fade" statusBarTranslucent onRequestClose={() => undefined}>
        <BootScreen
          title="Moving your workspace to the cloud"
          detail={
            syncUpload && syncUpload.total > 0
              ? `${syncUpload.done} of ${syncUpload.total} uploaded. Keep Pravah open.`
              : "Keep Pravah open."
          }
        />
      </Modal>
      <CompletedTaskSheet
        task={selectedCompletedTask}
        linkedGoalName={
          selectedCompletedTask ? taskGoalNames.get(String(selectedCompletedTask._id)) : undefined
        }
        onClose={closeCompletedTaskDetail}
        onDelete={(taskId) => {
          closeCompletedTaskDetail();
          deleteTaskWithImagePause(taskId);
        }}
        onReopen={(taskId) => {
          closeCompletedTaskDetail();
          reopenTask(taskId);
        }}
        onViewGoal={
          selectedCompletedTask && goalLinks[String(selectedCompletedTask._id)]
            ? viewLinkedGoalFromCompletedTask
            : undefined
        }
        resolveTaskImage={resolveTaskImage}
      />

      {__DEV__ ? (
        <DiagnosticsPanel
          visible={showDiagnostics}
          activeTab={activeTab}
          inboxCount={displayInboxCount}
          timelineCount={displayScheduledTasks.length}
          completedCount={displayCompletedCount}
          pendingMutations={pendingMutations}
          retryQueueCount={retryQueueCount}
          isKairoActive={isKairoActive}
          isAllTasksReady={isAllTasksReady}
          usingSnapshot={shouldUseWorkspaceSnapshot}
          isDataBootstrapReady={isDataBootstrapReady}
          onToggle={() => setShowDiagnostics((visible) => !visible)}
          onShareDiagnostics={() => void handleShareDiagnostics()}
          events={diagnosticEvents}
        />
      ) : null}
    </SafeAreaView>
  );
}

// ── Launch gate ──────────────────────────────────────────────────────────
// Fonts and the SecureStore-backed auth cache are still true preconditions for
// a stable first paint, but they should resolve in parallel under one surface
// instead of showing a chain of near-identical full-screen boot frames.

// Fonts get a bounded head start, not a veto: diagnostics showed the bundled
// Geist set taking ~3s on device, holding a ready session behind a blank boot
// screen. Past this cap the shell renders with system-font fallback and text
// picks up Geist on subsequent re-renders (RN does not retroactively restyle
// already-mounted text, so a hard decouple would leave stale glyphs).
const FONT_WAIT_MAX_MS = 1200;

function LaunchGate({ children }: { children: ReactNode }) {
  const [storageReady, setStorageReady] = useState(false);
  const [fontWaitExpired, setFontWaitExpired] = useState(false);
  const [fontsLoaded] = useGeistFonts({
    Geist_400Regular,
    Geist_500Medium,
    Geist_600SemiBold,
    Geist_700Bold,
    GeistMono_500Medium,
  });
  const reducedMotion = useReducedMotion();
  const launchReady = (fontsLoaded || fontWaitExpired) && storageReady;
  const [handoffOpacity] = useState(() => new LegacyAnimated.Value(1));
  const [showHandoffOverlay, setShowHandoffOverlay] = useState(true);

  useEffect(() => {
    let mounted = true;
    authStorageReady.finally(() => {
      if (mounted) {
        mobileLogger.info("auth_storage_ready");
        setStorageReady(true);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!fontsLoaded) return;
    mobileLogger.info("fonts_ready");
  }, [fontsLoaded]);

  useEffect(() => {
    if (fontsLoaded) return;
    const timer = setTimeout(() => {
      mobileLogger.warn("fonts_wait_timeout", { capMs: FONT_WAIT_MAX_MS });
      setFontWaitExpired(true);
    }, FONT_WAIT_MAX_MS);
    return () => clearTimeout(timer);
  }, [fontsLoaded]);

  useEffect(() => {
    if (!launchReady) return;
    if (reducedMotion) {
      handoffOpacity.setValue(0);
      return;
    }

    handoffOpacity.setValue(1);
    const animation = LegacyAnimated.timing(handoffOpacity, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setShowHandoffOverlay(false);
    });
    return () => animation.stop();
  }, [handoffOpacity, launchReady, reducedMotion]);

  if (!launchReady) {
    const detail = !fontsLoaded
      ? "Loading Pravah's interface."
      : "Restoring your secure session cache.";
    return <BootScreen detail={detail} />;
  }

  return (
    <View style={launchStyles.container}>
      <Animated.View entering={FadeIn.duration(reducedMotion ? 0 : 180)} style={launchStyles.content}>
        {children}
      </Animated.View>
      {!reducedMotion && showHandoffOverlay ? (
        <LegacyAnimated.View
          pointerEvents="none"
          style={[launchStyles.overlay, { opacity: handoffOpacity }]}
        >
          <BootScreen detail="Opening your workspace." />
        </LegacyAnimated.View>
      ) : null}
    </View>
  );
}

type LocalOpenState = { ownerId: string; store: PravahStore } | { error: Error } | null;

const imageMoveFiles: ImageMoveFiles = {
  hold: holdLocalTaskImageForMove,
  remove: removeHeldTaskImage,
};

/**
 * Mounts the workspace for this install's mode: the cloud tree under the
 * Convex provider, or the local tree on the device's SQLite store. Local
 * mode mounts no Convex provider at all, so it never opens a socket or asks
 * the auth server for a session. Changing mode remounts the whole tree.
 */
function WorkspaceModeGate() {
  const stored = useWorkspaceMode();
  const mode: WorkspaceMode | undefined = stored === undefined ? undefined : (stored ?? "cloud");
  const [local, setLocal] = useState<LocalOpenState>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  // A new visit to local mode must not render the store a wipe just closed.
  const [lastMode, setLastMode] = useState(mode);
  if (lastMode !== mode) {
    setLastMode(mode);
    setLocal(null);
  }

  useEffect(() => {
    void loadWorkspaceMode();
  }, []);

  useEffect(() => {
    if (mode !== "local") return;
    let cancelled = false;
    openLocalWorkspace().then(
      (opened) => {
        if (!cancelled) setLocal({ ownerId: opened.ownerId, store: opened.store });
      },
      (error: unknown) => {
        if (!cancelled) setLocal({ error: error instanceof Error ? error : new Error(String(error)) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [mode, openAttempt]);

  if (mode === undefined) return <BootScreen />;

  if (mode === "cloud") {
    // Idempotent: the tree below always renders against the store chosen here.
    selectStore(convexStore);
    return (
      <ConvexClientProvider>
        <CloudSessionSource>
          <RootErrorBoundary>
            <ConfirmProvider>
              <MobileApp />
            </ConfirmProvider>
          </RootErrorBoundary>
        </CloudSessionSource>
      </ConvexClientProvider>
    );
  }

  if (!local) return <BootScreen detail="Opening your workspace." />;
  if ("error" in local) {
    return (
      <BootScreen
        title="Could not open your workspace"
        detail={local.error.message}
        actionLabel="Retry"
        onActionPress={() => {
          setLocal(null);
          setOpenAttempt((attempt) => attempt + 1);
        }}
      />
    );
  }
  selectStore(local.store);
  return (
    <ActiveWorkspaceContext.Provider value={{ mode: "local", ownerId: local.ownerId }}>
      <RootErrorBoundary>
        <ConfirmProvider>
          <MobileApp />
        </ConfirmProvider>
      </RootErrorBoundary>
    </ActiveWorkspaceContext.Provider>
  );
}

// ── Root ────────────────────────────────────────────────────────────────

export default function App() {
  return (
    <ObserveRoot>
      <SafeAreaProvider>
        <GestureHandlerRootView style={{ flex: 1 }}>
          <KeyboardProvider>
            <LaunchGate>
              <WorkspaceModeGate />
            </LaunchGate>
          </KeyboardProvider>
        </GestureHandlerRootView>
      </SafeAreaProvider>
    </ObserveRoot>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────

const styles = createThemedStyles({
  // Main layout
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  runtimeNotice: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.bgSurface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  runtimeNoticeText: {
    ...typography.bodyMd,
    color: colors.textMuted,
    textAlign: "center",
  },
  tabScreen: {
    flex: 1,
  },
  // Inactive-but-visited tabs stay mounted so revisits are instant; hiding
  // via display:none removes them from layout and touch handling entirely.
  tabHidden: {
    display: "none",
  },
  chrome: {
    flex: 1,
  },
  // Header — typography-first, no enclosing card. Previous vertical footprint:
  // top inset + 4 + 24 + 16 + 34 + 4 + 14 = top inset + 96px.
  // Compact footprint: top inset + 4 + 34 + 2 + 14 + 12 = top inset + 62px.
  header: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  headerMain: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.md,
  },
  titleLockup: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  titleTextBlock: {
    flex: 1,
    minWidth: 0,
  },
  // View name lives on its own line below the lockup so it can breathe.
  // Sentence case, not uppercase \u2014 sentence case + serif is what gives the
  // app its editorial register.
  headerTitle: {
    color: colors.textPrimary,
    fontFamily: fonts.sansSemibold,
    fontSize: 22,
    lineHeight: 26,
    letterSpacing: -0.3,
  },
  // Mono uppercase log-line. Reads as metadata, never as a count badge.
  headerSubtitle: {
    color: colors.textMuted,
    ...typography.micro,
    marginTop: 2,
  },
  // Header links sit in a row so additional affordances (Kairo, Settings)
  // line up with the same visual weight rather than competing for spot.
  headerLinks: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  // Header actions share the same compact squircle button footprint.
  settingsLinkWrap: {
    width: 42,
    height: 42,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: radii.lg,
    borderCurve: "continuous",
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  settingsLink: {
    color: colors.textMuted,
    fontFamily: fonts.sansSemibold,
    fontSize: 18,
    letterSpacing: 1,
  },
  // Dev-only diagnostics entry: a mono log-line word in the header links row,
  // matching the settings affordance instead of floating over list content.
  diagLinkWrap: {
    minHeight: 32,
    justifyContent: "center",
    paddingVertical: spacing.xs,
  },
  diagLinkText: {
    ...typography.micro,
    color: colors.textMuted,
  },
  // Kairo entry point: the same quiet square squircle as the other header
  // actions, with the Kairo mark as its only label.
  kairoChip: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    borderCurve: "continuous",
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  // Toast — absolutely positioned under the header; floats over content.
  toastWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    zIndex: 20,
    elevation: 20,
    marginHorizontal: spacing.lg,
  },
  toastCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    borderCurve: "continuous",
    backgroundColor: colors.bgFloating,
  },
  toastError: {
    borderColor: colors.error,
  },
  toastInfo: {
    borderColor: colors.border,
  },
  toastText: {
    flex: 1,
    color: colors.textPrimary,
    ...typography.bodyMd,
  },
  toastAction: {
    minHeight: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
  },
  toastActionText: {
    ...typography.micro,
    color: colors.accent,
    fontWeight: "600",
  },
  toastDismiss: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -spacing.sm,
  },

  // Retry and sync surfaces share the same quiet tonal status language.
  retryBanner: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderFocus,
    borderRadius: radii.md,
    backgroundColor: colors.accentDim,
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  statusInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flex: 1,
  },
  retryBannerText: {
    color: colors.textPrimary,
    ...typography.bodyMd,
  },
  retryBannerAction: {
    color: colors.accent,
    ...typography.micro,
  },
  syncText: {
    color: colors.textMuted,
    ...typography.micro,
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    paddingLeft: spacing.md,
  },
  // Shared
  pressed: {
    opacity: 0.8,
  },
});

const launchStyles = createThemedStyles({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFill,
  },
});
