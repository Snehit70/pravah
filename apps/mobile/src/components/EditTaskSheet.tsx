import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  Animated,
  Keyboard,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ScrollView,
} from "react-native";
import { ScrollViewWithScrollbar } from "./ScrollViewWithScrollbar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { BlurView } from "expo-blur";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { haptic } from "../lib/haptic";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles, getThemeRuntimeSnapshot } from "../theme/themeRuntime";
import type { MobileTask } from "./TaskCard";
import { isTaskCompleted, isTaskOnTimeline } from "../lib/taskState";
import type { Id } from "../../../../convex/_generated/dataModel";
import {
  formatTime12h,
  priorityDotColor,
  priorityLabel,
  type TaskPriority,
} from "../lib/task-form";
import { useConfirm } from "../hooks/useConfirm";
import { useGoals } from "../hooks/useGoals";
import { goalLinksStore } from "../lib/goalLinks";
import { useGoalMutations } from "../hooks/useGoalMutations";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { ThemedDatePicker } from "./ThemedDatePicker";
import { InlineScheduleTime } from "./InlineScheduleTime";
import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  InfoCircleIcon,
  PencilIcon,
  TrashIcon,
} from "./UiIcons";
import NavGoalsAsset from "../assets/icons/nav-goals.svg";
import NavInboxAsset from "../assets/icons/nav-inbox.svg";
import { SearchField } from "./SearchField";
import { addDays, dateLabel, getLocalDateString, humanDate, toIsoDate } from "../lib/dates";
import { openTimeDraft, readTimeDraft, type ScheduleTimeDraft } from "../lib/schedule-time";
import { TaskImageFilmstrip, type TaskImageRetryState } from "./TaskImageFilmstrip";
import type { AcquiredTaskImageSource, TaskImageCoordinator, TaskImageSourceKind } from "../lib/taskImageCoordinator";
import { TaskImagePasteInput } from "./TaskImagePasteInput";

export type EditTaskSheetRef = {
  open: (task: MobileTask) => void;
  close: () => void;
};

type UndoPayload = {
  message: string;
};

type EditTaskSheetProps = {
  onSave: (data: {
    taskId: Id<"tasks">;
    title: string;
    description?: string;
    /** null clears the schedule (Convex strips undefined). */
    deadline?: string | null;
    time?: string | null;
    priority?: TaskPriority;
  }) => Promise<boolean>;
  isValidDeadline: (raw: string) => { value?: string; error?: string };
  onSheetChange?: (isOpen: boolean) => void;
  onComplete?: (taskId: Id<"tasks">) => void;
  onReopen?: (taskId: Id<"tasks">) => void;
  onScheduleToDate?: (taskId: Id<"tasks">, isoDate: string) => void;
  onUnschedule?: (taskId: Id<"tasks">) => void;
  onDelete?: (taskId: Id<"tasks">) => void;
  resolveTaskImage?: MobileTaskPropsImageResolver;
  imageCollections?: ReadonlyMap<string, NonNullable<MobileTask["imageCollection"]>>;
  taskImageCoordinator?: TaskImageCoordinator;
  onReorderTaskImages?: (args: {
    taskId: Id<"tasks">;
    orderedTaskImageIds: string[];
    expectedRevision: number;
  }) => TaskImageCollectionMutationResult | Promise<TaskImageCollectionMutationResult> | void;
  onCaptionTaskImage?: (args: {
    taskImageId: string;
    caption: string;
    expectedRevision: number;
  }) => TaskImageCollectionMutationResult | Promise<TaskImageCollectionMutationResult> | void;
  onRemoveTaskImage?: (args: {
    taskId: Id<"tasks">;
    taskImageId: string;
    orderedTaskImageIds: string[];
    expectedRevision: number;
  }) =>
    TaskImageCollectionMutationResult | Promise<TaskImageCollectionMutationResult> | void;
  onRestoreTaskImage?: (args: {
    taskId: Id<"tasks">;
    taskImageId: string;
    replaceTaskImageId?: string;
    expectedRevision: number;
  }) =>
    TaskImageCollectionMutationResult | Promise<TaskImageCollectionMutationResult> | void;
  onSelectTaskImage?: (args: {
    taskId: Id<"tasks">;
    expectedRevision: number;
    kind: TaskImageSourceKind;
    source?: AcquiredTaskImageSource;
  }) => TaskImageCollectionMutationResult | Promise<TaskImageCollectionMutationResult | undefined> | undefined;
  onRetryTaskImage?: (args: {
    taskId: Id<"tasks">;
    taskImageId: string;
    attempt?: number;
    failure?: TaskImageRetryState["failure"];
    onState?: (state: TaskImageRetryState) => void;
  }) => TaskImageRetryState | undefined | void | Promise<TaskImageRetryState | undefined | void>;
  onSaveComplete?: (
    undo: UndoPayload,
    task: MobileTask,
    previousState: DraftState,
  ) => void;
};

type MobileTaskPropsImageResolver = NonNullable<
  React.ComponentProps<typeof TaskImageFilmstrip>["resolveDelivery"]
>;

type TaskState = "inbox" | "timeline" | "completed";
type SheetMode = "inspector" | "when" | "priority" | "goal" | "details";

type DraftState = {
  title: string;
  description: string;
  deadline: string;
  time: string;
  priority: TaskPriority;
  goalId: string | null;
};

type TaskImageCollectionMutationResult = NonNullable<MobileTask["imageCollection"]> & {
  stale: boolean;
};
type TaskImageCollection = NonNullable<MobileTask["imageCollection"]>;

function orderedTaskImageIds(collection?: TaskImageCollection) {
  return [...(collection?.active ?? [])]
    .sort((left, right) => left.position - right.position)
    .map((image) => image.taskImageId);
}

function mergeTaskImageOrder(server: TaskImageCollection, localOrder: string[]): TaskImageCollection {
  const byId = new Map(server.active.map((image) => [image.taskImageId, image]));
  const active = [
    ...localOrder.flatMap((id) => {
      const image = byId.get(id);
      return image ? [{ ...image, position: 0 }] : [];
    }),
    ...server.active
      .filter((image) => !localOrder.includes(image.taskImageId))
      .map((image, index) => ({ ...image, position: localOrder.length + index })),
  ].map((image, position) => ({ ...image, position }));
  return { ...server, active };
}

const PRIORITY_OPTIONS: Array<{ value: TaskPriority; label: string; detail: string }> = [
  { value: undefined, label: "No priority", detail: "" },
  { value: "p1", label: "P1", detail: "High" },
  { value: "p2", label: "P2", detail: "Medium" },
  { value: "p3", label: "P3", detail: "Low" },
];

function formatTimestamp(ms?: number): string | null {
  if (!ms) return null;
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function whenLabel(deadline: string, time: string): string {
  if (!deadline) return "Inbox";
  const today = getLocalDateString();
  const tomorrow = toIsoDate(addDays(new Date(), 1));
  const day = dateLabel(deadline, today, tomorrow);
  return time ? `${day} · ${formatTime12h(time)}` : day;
}

function statusLabel(state: TaskState | null, deadline: string, completedAt?: number): string {
  if (state === "completed") {
    return `COMPLETED${completedAt ? ` · ${formatTimestamp(completedAt)?.toUpperCase()}` : ""}`;
  }
  if (!deadline) return "INBOX TASK";
  return `PLANNED · ${whenLabel(deadline, "").toUpperCase()}`;
}

function PlanningRow({
  icon,
  label,
  value,
  valueColor,
  onPress,
  selected,
  showChevron = true,
  expandable = false,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  valueColor?: string;
  onPress?: () => void;
  selected?: boolean;
  showChevron?: boolean;
  expandable?: boolean;
}) {
  const body = (
    <>
      <View style={styles.planningIcon}>{icon}</View>
      <Text style={styles.planningLabel}>{label}</Text>
      <Text style={[styles.planningValue, valueColor ? { color: valueColor } : null]} numberOfLines={1}>
        {value}
      </Text>
      {selected ? <CheckIcon color={colors.accent} size={17} /> : expandable ? (
        <ChevronDownIcon color={colors.textMuted} size={16} />
      ) : showChevron && onPress ? <ChevronRightIcon color={colors.textMuted} size={16} /> : null}
    </>
  );

  if (!onPress) return <View style={styles.planningRow}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      accessibilityState={expandable ? { expanded: false } : undefined}
      style={({ pressed }) => [styles.planningRow, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  );
}

export const EditTaskSheet = forwardRef<EditTaskSheetRef, EditTaskSheetProps>(
  function EditTaskSheet(
    {
      onSave,
      isValidDeadline,
      onSheetChange,
      onComplete,
      onReopen,
      onScheduleToDate: _onScheduleToDate,
      onUnschedule,
      onDelete,
      resolveTaskImage,
      imageCollections,
      taskImageCoordinator,
      onReorderTaskImages,
      onCaptionTaskImage,
      onRemoveTaskImage,
      onRestoreTaskImage,
      onSelectTaskImage,
      onRetryTaskImage,
      onSaveComplete,
    },
    ref,
  ) {
    const openSeqRef = useRef(0);
    const captionSessionRef = useRef(0);
    const activeTaskIdRef = useRef<Id<"tasks"> | null>(null);
    const confirm = useConfirm();
    const insets = useSafeAreaInsets();
    const reducedMotion = useReducedMotion();
    const { goals } = useGoals();
    const { setGoalLink } = useGoalMutations();

    const [visible, setVisible] = useState(false);
    const [taskId, setTaskId] = useState<Id<"tasks"> | null>(null);
    const [currentTask, setCurrentTask] = useState<MobileTask | null>(null);
    const [initialImageOrder, setInitialImageOrder] = useState<string[]>([]);
    const [taskState, setTaskState] = useState<TaskState | null>(null);
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [deadline, setDeadline] = useState("");
    const [time, setTime] = useState("");
    const [priority, setPriority] = useState<TaskPriority>(undefined);
    const [draftGoalId, setDraftGoalId] = useState<string | null>(null);
    const [initialDraft, setInitialDraft] = useState<DraftState | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [mode, setMode] = useState<SheetMode>("inspector");
    const [titleEditing, setTitleEditing] = useState(false);
    const [notesEditing, setNotesEditing] = useState(false);
    const [goalQuery, setGoalQuery] = useState("");
    const [overflowOpen, setOverflowOpen] = useState(false);
    const [showDatePicker, setShowDatePicker] = useState(false);
    const [timeDraft, setTimeDraft] = useState<ScheduleTimeDraft | null>(null);
    const whenScroll = useRef<ScrollView>(null);
    const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
    const isEditingTime = timeDraft !== null;
    const timeKeyboardVisible = mode === "when" && isEditingTime && keyboardVisible;
    const editedTime = timeDraft && readTimeDraft(timeDraft);

    const revealTimeFields = useCallback(() => {
      if (timeKeyboardVisible) whenScroll.current?.scrollToEnd({ animated: false });
    }, [timeKeyboardVisible]);

    useEffect(revealTimeFields, [revealTimeFields]);

    const cancelTimeEdit = useCallback(() => {
      Keyboard.dismiss();
      setTimeDraft(null);
    }, []);

    const updateTimeDraft = useCallback((next: ScheduleTimeDraft) => {
      setTimeDraft((previous) => {
        if (!previous || (previous.hour === next.hour && previous.minute === next.minute && previous.period === next.period)) {
          return previous;
        }
        return next;
      });
    }, []);
    const imageMutationQueue = useRef<Promise<void>>(Promise.resolve());
    const imageRevision = useRef<number | undefined>(undefined);
    const [screenTransition] = useState(() => new Animated.Value(1));
    const previousMode = useRef<SheetMode>("inspector");
    const [uploadRevision, setUploadRevision] = useState(0);

    useEffect(() => {
      if (!visible || !taskImageCoordinator) return;
      return taskImageCoordinator.subscribe(() => setUploadRevision((revision) => revision + 1));
    }, [taskImageCoordinator, visible]);

    const taskImages = useMemo(() => {
      void uploadRevision;
      const local = new Map(taskImageCoordinator?.getTaskImageViewStates(String(taskId))
        .flatMap((image) => image.taskImageId ? [[image.taskImageId, image] as const] : []));
      return (currentTask?.imageCollection?.active ?? []).map((image) => {
        const upload = local.get(image.taskImageId);
        if (!upload) {
          if (taskImageCoordinator && !taskImageCoordinator.isHydrated()) return image;
          return (image.state === "failed" && image.failure?.retryable)
            || ["pending", "uploading", "verifying"].includes(image.state)
            ? { ...image, retryAvailable: false }
            : image;
        }
        if (image.state === "ready") return { ...image, retryAvailable: true };

        const serverAttempt = image.attempt ?? 0;
        const localAttempt = upload.attempt ?? 0;
        const localIsRestarting = upload.restartAttempt === true;
        const localPreview = upload.previewUri ?? image.previewUri;
        const serverIsNewer = serverAttempt > localAttempt;
        const serverFailureIsCurrent = image.state === "failed"
          && serverAttempt >= localAttempt
          && !localIsRestarting;
        if (serverIsNewer || serverFailureIsCurrent) {
          return { ...image, previewUri: localPreview, retryAvailable: true };
        }

        const serverIsAhead = image.state === "verifying"
          || (image.state === "uploading" && upload.state === "pending");
        if (serverIsAhead && !localIsRestarting) {
          return { ...image, previewUri: localPreview, retryAvailable: true };
        }
        return {
          ...image,
          state: upload.state,
          attempt: localAttempt,
          retryAvailable: true,
          previewUri: upload.previewUri ?? image.previewUri,
          progress: upload.progress,
          failure: upload.failure,
        };
      });
    }, [currentTask?.imageCollection?.active, taskId, taskImageCoordinator, uploadRevision]);

    useEffect(() => {
      if (!visible || !taskId) return;
      const collection = imageCollections?.get(String(taskId));
      if (!collection || collection.revision < (imageRevision.current ?? 0)) return;
      setCurrentTask((previous) => {
        if (!previous || previous._id !== taskId) return previous;
        if (collection.revision < (previous.imageCollection?.revision ?? 0)) return previous;
        const previousImages = new Map(previous.imageCollection?.active.map((image) => [image.taskImageId, image]));
        const withPreviews = {
          ...collection,
          active: collection.active.map((image) => {
            const previewUri = image.previewUri ?? previousImages.get(image.taskImageId)?.previewUri;
            return previewUri ? { ...image, previewUri } : image;
          }),
        };
        const currentOrder = orderedTaskImageIds(previous.imageCollection);
        const hasDraftOrder = currentOrder.join("\u0000") !== initialImageOrder.join("\u0000");
        const next = hasDraftOrder ? mergeTaskImageOrder(withPreviews, currentOrder) : withPreviews;
        imageRevision.current = collection.revision;
        return { ...previous, imageCollection: { ...next, primary: next.active[0] } };
      });
      setInitialImageOrder((current) => {
        const next = orderedTaskImageIds(collection);
        return current.join("\u0000") === next.join("\u0000") ? current : next;
      });
    }, [imageCollections, initialImageOrder, taskId, visible]);

    const closeModal = useCallback(
      (notify = true) => {
        captionSessionRef.current += 1;
        activeTaskIdRef.current = null;
        Keyboard.dismiss();
        setVisible(false);
        setTaskId(null);
        setCurrentTask(null);
        setInitialImageOrder([]);
        setTaskState(null);
        setInitialDraft(null);
        setDraftGoalId(null);
        setMode("inspector");
        setTitleEditing(false);
        setNotesEditing(false);
        setGoalQuery("");
        setOverflowOpen(false);
        setShowDatePicker(false);
        setTimeDraft(null);
        imageMutationQueue.current = Promise.resolve();
        imageRevision.current = undefined;
        if (notify) onSheetChange?.(false);
      },
      [onSheetChange],
    );

    const hasUnsavedChanges = useMemo(() => {
      if (!initialDraft || !taskId) return false;
      const currentImageOrder = [...(currentTask?.imageCollection?.active ?? [])]
        .sort((left, right) => left.position - right.position)
        .map((image) => image.taskImageId);
      return (
        title !== initialDraft.title ||
        description !== initialDraft.description ||
        deadline !== initialDraft.deadline ||
        time !== initialDraft.time ||
        priority !== initialDraft.priority ||
        draftGoalId !== initialDraft.goalId ||
        currentImageOrder.join("\u0000") !== initialImageOrder.join("\u0000")
      );
    }, [currentTask?.imageCollection?.active, deadline, description, draftGoalId, initialDraft, initialImageOrder, priority, taskId, time, title]);

    const canSave = Boolean(title.trim()) && hasUnsavedChanges && !saving;
    const linkedGoal = draftGoalId ? goals.find((goal) => goal.id === draftGoalId) ?? null : null;
    const filteredGoals = useMemo(() => {
      const query = goalQuery.trim().toLocaleLowerCase();
      if (!query) return goals;
      return goals.filter((goal) => goal.text.toLocaleLowerCase().includes(query));
    }, [goalQuery, goals]);

    const attachTaskImage = useCallback((kind: TaskImageSourceKind, source?: AcquiredTaskImageSource) => {
      if (!currentTask || !onSelectTaskImage || isTaskCompleted(currentTask)) return Promise.resolve();
      const session = captionSessionRef.current;
      const sourceTaskId = currentTask._id;
      const isCurrentSession = () =>
        session === captionSessionRef.current && activeTaskIdRef.current === sourceTaskId;
      const work = imageMutationQueue.current.catch(() => undefined).then(async () => {
        if (!isCurrentSession()) return;
        const result = await onSelectTaskImage({
          taskId: sourceTaskId,
          expectedRevision: imageRevision.current ?? currentTask.imageCollection?.revision ?? 0,
          kind,
          ...(source ? { source } : {}),
        });
        if (!result || !isCurrentSession()) return;
        imageRevision.current = result.revision;
        const { stale, ...imageCollection } = result;
        setCurrentTask((previous) => {
          if (!previous) return previous;
          const previousById = new Map(
            (previous.imageCollection?.active ?? []).map((image) => [image.taskImageId, image])
          );
          const withLocalPreviews = {
            ...imageCollection,
            active: imageCollection.active.map((image) => {
              const previewUri = image.previewUri ?? previousById.get(image.taskImageId)?.previewUri;
              return previewUri ? { ...image, previewUri } : image;
            }),
          };
          return {
            ...previous,
            imageCollection: mergeTaskImageOrder(withLocalPreviews, orderedTaskImageIds(previous.imageCollection)),
          };
        });
        setInitialImageOrder(orderedTaskImageIds(imageCollection));
        if (stale) setError("Task images changed. Please try again.");
      });
      imageMutationQueue.current = work.catch(() => undefined);
      return work;
    }, [currentTask, onSelectTaskImage]);

    const pasteTaskImage = useCallback(async (source: AcquiredTaskImageSource) => {
      setError(null);
      await attachTaskImage("paste", source);
    }, [attachTaskImage]);

    const saveTaskImageCaption = useCallback((taskImageId: string, caption: string) => {
      const sessionToken = captionSessionRef.current;
      const sourceTaskId = activeTaskIdRef.current;
      if (!sourceTaskId) return;
      const isCurrentSession = () =>
        captionSessionRef.current === sessionToken && activeTaskIdRef.current === sourceTaskId;
      imageMutationQueue.current = imageMutationQueue.current.catch(() => undefined).then(async () => {
        if (!isCurrentSession()) return;
        const revision = imageRevision.current ?? currentTask?.imageCollection?.revision ?? 0;
        const result = await onCaptionTaskImage?.({ taskImageId, caption, expectedRevision: revision });
        if (!result || !isCurrentSession()) return;
        if (result.stale) {
          imageRevision.current = undefined;
          setError("Task images changed while you were editing. Review the current image and try again.");
          return;
        }
        imageRevision.current = result.revision;
        const { stale: _, ...imageCollection } = result;
        setCurrentTask((previousTask) => previousTask ? {
          ...previousTask,
          imageCollection: mergeTaskImageOrder(imageCollection, orderedTaskImageIds(previousTask.imageCollection)),
        } : previousTask);
      }).catch(() => {
        if (isCurrentSession()) setError("Couldn’t update Task image. Try again.");
      });
    }, [currentTask?.imageCollection?.revision, onCaptionTaskImage]);

    useEffect(() => {
      if (previousMode.current === mode) return;
      previousMode.current = mode;
      if (reducedMotion) {
        screenTransition.setValue(1);
        return;
      }
      screenTransition.stopAnimation();
      screenTransition.setValue(0);
      Animated.timing(screenTransition, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }).start();
    }, [mode, reducedMotion, screenTransition]);

    const restoreInitialDraft = useCallback(() => {
      if (!initialDraft) return;
      setTitle(initialDraft.title);
      setDescription(initialDraft.description);
      setDeadline(initialDraft.deadline);
      setTime(initialDraft.time);
      setPriority(initialDraft.priority);
      setDraftGoalId(initialDraft.goalId);
      setCurrentTask((previous) => {
        if (!previous?.imageCollection) return previous;
        const byId = new Map(previous.imageCollection.active.map((image) => [image.taskImageId, image]));
        const active = initialImageOrder.flatMap((taskImageId, position) => {
          const image = byId.get(taskImageId);
          return image ? [{ ...image, position }] : [];
        });
        return {
          ...previous,
          imageCollection: { ...previous.imageCollection, active, primary: active[0] },
        };
      });
      setError(null);
      setMode("inspector");
      setTitleEditing(false);
      setNotesEditing(false);
      cancelTimeEdit();
    }, [cancelTimeEdit, initialDraft, initialImageOrder]);

    const requestClose = useCallback(async () => {
      if (isEditingTime) {
        cancelTimeEdit();
        return;
      }
      if (mode !== "inspector") {
        setMode("inspector");
        setGoalQuery("");
        setOverflowOpen(false);
        return;
      }
      if (!hasUnsavedChanges) {
        closeModal();
        return;
      }
      const discard = await confirm({
        title: "Discard your changes?",
        message: `Changes to “${initialDraft?.title || title || "this task"}” will be lost.`,
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        destructive: true,
      });
      if (discard) closeModal();
    }, [cancelTimeEdit, closeModal, confirm, hasUnsavedChanges, initialDraft?.title, isEditingTime, mode, title]);
    useImperativeHandle(
      ref,
      () => ({
        open: (task: MobileTask) => {
          const seq = openSeqRef.current + 1;
          openSeqRef.current = seq;
          captionSessionRef.current += 1;
          activeTaskIdRef.current = task._id;
          imageMutationQueue.current = Promise.resolve();
          imageRevision.current = task.imageCollection?.revision;
          void goalLinksStore.hydrate().then(() => {
            if (openSeqRef.current !== seq) return;
            const currentGoalId = goalLinksStore.goalFor(String(task._id)) ?? null;
            const nextState: TaskState = isTaskCompleted(task)
              ? "completed"
              : isTaskOnTimeline(task)
                ? "timeline"
                : "inbox";
            const draft: DraftState = {
              title: task.title,
              description: task.description ?? "",
              deadline: task.deadline ?? "",
              time: task.time ?? "",
              priority: task.priority,
              goalId: currentGoalId,
            };
            setCurrentTask(task);
            setInitialImageOrder([...(task.imageCollection?.active ?? [])]
              .sort((left, right) => left.position - right.position)
              .map((image) => image.taskImageId));
            setTaskId(task._id);
            setTaskState(nextState);
            setTitle(draft.title);
            setDescription(draft.description);
            setDeadline(draft.deadline);
            setTime(draft.time);
            setPriority(draft.priority);
            setDraftGoalId(draft.goalId);
            setInitialDraft(draft);
            setSaving(false);
            setError(null);
            setMode("inspector");
            setTimeDraft(null);
            setTitleEditing(false);
            setNotesEditing(false);
            setGoalQuery("");
            setOverflowOpen(false);
            setVisible(true);
            onSheetChange?.(true);
            haptic.light();
          });
        },
        close: () => {
          if (isEditingTime) {
            cancelTimeEdit();
            return;
          }
          openSeqRef.current += 1;
          captionSessionRef.current += 1;
          activeTaskIdRef.current = null;
          void requestClose();
        },
      }),
      [cancelTimeEdit, isEditingTime, onSheetChange, requestClose],
    );

    const handleSave = useCallback(async () => {
      if (!taskId || !initialDraft || !title.trim() || saving) return;
      const deadlineResult = isValidDeadline(deadline);
      if (deadlineResult.error) {
        setError(deadlineResult.error);
        haptic.error();
        return;
      }

      const savedDraft: DraftState = {
        title: title.trim(),
        description: description.trim(),
        deadline: deadlineResult.value ?? "",
        time: deadlineResult.value ? time.trim() : "",
        priority,
        goalId: draftGoalId,
      };
      const previousState = { ...initialDraft };
      setSaving(true);
      setError(null);
      await imageMutationQueue.current;
      const orderedTaskImageIds = [...(currentTask?.imageCollection?.active ?? [])]
        .sort((left, right) => left.position - right.position)
        .map((image) => image.taskImageId);
      let persistedImageCollection = currentTask?.imageCollection;
      if (
        onReorderTaskImages &&
        orderedTaskImageIds.join("\u0000") !== initialImageOrder.join("\u0000")
      ) {
        try {
          const result = await onReorderTaskImages({
            taskId,
            orderedTaskImageIds,
            expectedRevision: imageRevision.current ?? currentTask?.imageCollection?.revision ?? 0,
          });
          if (result) {
            const { stale, ...imageCollection } = result;
            persistedImageCollection = imageCollection;
            setCurrentTask((previous) => previous ? { ...previous, imageCollection } : previous);
            if (stale) {
              setInitialImageOrder(
                [...imageCollection.active]
                  .sort((left, right) => left.position - right.position)
                  .map((image) => image.taskImageId),
              );
              setSaving(false);
              setError("Task images changed while you were editing. Review the current order and try again.");
              haptic.error();
              return;
            }
            setInitialImageOrder(orderedTaskImageIds);
            imageRevision.current = undefined;
          }
        } catch {
          setSaving(false);
          setError("Couldn’t reorder Task images. Try again.");
          haptic.error();
          return;
        }
      }
      const success = await onSave({
        taskId,
        title: savedDraft.title,
        description: savedDraft.description || undefined,
        // null (not undefined) so Convex keeps the field and clears the schedule
        deadline: savedDraft.deadline || null,
        time: savedDraft.deadline ? savedDraft.time || null : null,
        priority: savedDraft.priority,
      });
      setSaving(false);
      if (!success) {
        setError("Couldn’t save changes. Try again.");
        haptic.error();
        return;
      }

      if (previousState.goalId !== savedDraft.goalId) {
        setGoalLink(String(taskId), savedDraft.goalId);
      }
      const sourceTask = currentTask;
      if (sourceTask) {
        setCurrentTask({
          ...sourceTask,
          imageCollection: persistedImageCollection ?? sourceTask.imageCollection,
          title: savedDraft.title,
          description: savedDraft.description || undefined,
          deadline: savedDraft.deadline || undefined,
          time: savedDraft.deadline ? savedDraft.time || undefined : undefined,
          priority: savedDraft.priority,
        });
        onSaveComplete?.({ message: "Changes saved" }, sourceTask, previousState);
      }
      // Close on save. Staying open kept the footer's primary action in the same
      // spot, so a quick second tap could land on a row action underneath.
      closeModal();
      haptic.success();
    }, [
      closeModal,
      currentTask,
      deadline,
      description,
      draftGoalId,
      initialDraft,
      isValidDeadline,
      onSave,
      onSaveComplete,
      onReorderTaskImages,
      priority,
      saving,
      setGoalLink,
      taskId,
      time,
      title,
      initialImageOrder,
    ]);

    const deleteTask = useCallback(async () => {
      if (!taskId || !onDelete) return;
      const ok = await confirm({
        title: `Delete “${title || "task"}”?`,
        message: "It will be removed from active planning. You can restore it for 30 minutes.",
        confirmLabel: "Delete task",
        cancelLabel: "Cancel",
        destructive: true,
      });
      if (!ok) return;
      onDelete(taskId);
      closeModal();
    }, [closeModal, confirm, onDelete, taskId, title]);

    const chooseDeadline = useCallback((value: string) => {
      cancelTimeEdit();
      setDeadline(value);
      if (!value) setTime("");
      setError(null);
      setMode("inspector");
      haptic.selection();
    }, [cancelTimeEdit]);

    const completed = taskState === "completed";
    const planningWhen = whenLabel(deadline, time);
    const planningPriority = priority ? `${priorityLabel(priority)} · ${priority === "p1" ? "High" : priority === "p2" ? "Medium" : "Low"}` : "No priority";
    const planningGoal = linkedGoal?.text ?? "No goal";

    const renderUtilityHeader = () => (
      <>
        <View style={styles.handleBar} />
        <View style={styles.utilityHeader}>
          <View style={styles.iconButton} />
          <Text style={styles.utilityLabel}>TASK</Text>
          <Pressable
            onPress={() => setOverflowOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityLabel="More task actions"
            accessibilityState={{ expanded: overflowOpen }}
            hitSlop={12}
            style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
          >
            <Text style={styles.moreGlyph}>•••</Text>
          </Pressable>
        </View>
        {overflowOpen ? (
          <View style={styles.overflowMenu}>
            <Pressable
              onPress={() => {
                setOverflowOpen(false);
                setMode("details");
              }}
              accessibilityRole="button"
              accessibilityLabel="View task details"
              style={({ pressed }) => [styles.menuItem, pressed && styles.pressed]}
            >
              <InfoCircleIcon color={colors.textSecondary} size={18} />
              <Text style={styles.menuItemText}>Task details</Text>
            </Pressable>
            {onDelete && !completed ? (
              <Pressable
                onPress={() => {
                  setOverflowOpen(false);
                  void deleteTask();
                }}
                accessibilityRole="button"
                accessibilityLabel="Delete task"
                style={({ pressed }) => [styles.menuItem, pressed && styles.pressed]}
              >
                <TrashIcon color={colors.error} size={18} />
                <Text style={[styles.menuItemText, { color: colors.error }]}>Delete task</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </>
    );

    const renderPickerHeader = (label: string, onBack?: () => void) => (
      <>
        <View style={styles.handleBar} />
        <View style={styles.pickerHeader}>
          <Pressable
            onPress={onBack ?? (() => {
              setMode("inspector");
              setGoalQuery("");
              Keyboard.dismiss();
            })}
            accessibilityRole="button"
            accessibilityLabel={onBack ? "Cancel time edit" : "Back to task inspector"}
            hitSlop={12}
            style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
          >
            <ChevronLeftIcon color={colors.textPrimary} size={21} />
          </Pressable>
          <Text style={styles.pickerTitle}>{label}</Text>
          <View style={styles.iconButton} />
        </View>
      </>
    );

    const renderWhenPicker = () => {
      const today = getLocalDateString();
      const tomorrow = toIsoDate(addDays(new Date(), 1));
      const options = [
        { label: "Inbox", value: "", icon: <NavInboxAsset color={colors.textSecondary} width={19} height={19} /> },
        { label: "Today", value: today, icon: <CalendarIcon color={colors.textSecondary} size={19} /> },
        { label: "Tomorrow", value: tomorrow, icon: <CalendarIcon color={colors.warning} size={19} /> },
      ];
      return (
        <>
          {renderPickerHeader("When", timeDraft ? cancelTimeEdit : undefined)}
          <ScrollViewWithScrollbar
            ref={whenScroll}
            contentContainerStyle={[styles.pickerContent, timeDraft && styles.inlinePickerContent]}
            keyboardShouldPersistTaps="handled"
            onLayout={revealTimeFields}
            onContentSizeChange={revealTimeFields}
          >
            <View style={styles.optionGroup}>
              {options.map((option) => (
                <PlanningRow
                  key={option.label}
                  icon={option.icon}
                  label={option.label}
                  value=""
                  selected={deadline === option.value}
                  showChevron={false}
                  onPress={() => chooseDeadline(option.value)}
                />
              ))}
              <PlanningRow
                icon={<CalendarIcon color={colors.textSecondary} size={19} />}
                label="Pick a date…"
                value=""
                onPress={() => {
                  Keyboard.dismiss();
                  setShowDatePicker(true);
                }}
              />
            </View>
            {deadline ? (
              <View style={styles.optionGroup}>
                {timeDraft ? (
                  <InlineScheduleTime
                    deadline={deadline}
                    draft={timeDraft}
                    keyboardVisible={timeKeyboardVisible}
                    onChange={updateTimeDraft}
                  />
                ) : (
                  <PlanningRow
                    icon={<ClockIcon color={colors.textSecondary} size={19} />}
                    label={time ? "Time" : "Add time"}
                    value={time ? formatTime12h(time) : ""}
                    expandable
                    onPress={() => setTimeDraft(openTimeDraft(time))}
                  />
                )}
                {!timeKeyboardVisible ? (
                  <Pressable
                    onPress={() => chooseDeadline("")}
                    accessibilityRole="button"
                    accessibilityLabel="Clear schedule"
                    style={({ pressed }) => [styles.clearSchedule, timeDraft && styles.inlineClearSchedule, pressed && styles.pressed]}
                  >
                    <TrashIcon color={colors.error} size={17} />
                    <Text style={styles.clearScheduleText}>Clear schedule</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {!timeKeyboardVisible ? (
              <View style={styles.schedulePreview}>
                <Text style={styles.sectionKicker}>SCHEDULE PREVIEW</Text>
                <Text style={styles.previewValue}>{timeDraft ? whenLabel(deadline, editedTime ?? time) : planningWhen}</Text>
                <Text style={styles.previewDetail}>{deadline ? humanDate(deadline) : "Returns this task to Inbox"}</Text>
              </View>
            ) : null}
          </ScrollViewWithScrollbar>
        </>
      );
    };

    const renderPriorityPicker = () => (
      <>
        {renderPickerHeader("Priority")}
        <ScrollViewWithScrollbar contentContainerStyle={styles.pickerContent}>
          <View style={styles.optionGroup}>
            {PRIORITY_OPTIONS.map((option) => {
              const label = option.detail ? `${option.label} · ${option.detail}` : option.label;
              return (
                <PlanningRow
                  key={option.label}
                  icon={<View style={[styles.priorityDot, { backgroundColor: priorityDotColor(option.value) }]} />}
                  label={label}
                  value=""
                  selected={priority === option.value}
                  showChevron={false}
                  onPress={() => {
                    setPriority(option.value);
                    setMode("inspector");
                    haptic.selection();
                  }}
                />
              );
            })}
          </View>
          <Text style={styles.helperText}>Set priority to help focus on what matters most.</Text>
        </ScrollViewWithScrollbar>
      </>
    );

    const renderGoalPicker = () => (
      <>
        {renderPickerHeader("Goal")}
        <View style={styles.searchWrap}>
          <SearchField
            value={goalQuery}
            onChangeText={setGoalQuery}
            placeholder="Search goals…"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Search goals"
            autoFocus
          />
        </View>
        <ScrollViewWithScrollbar contentContainerStyle={styles.goalList} keyboardShouldPersistTaps="handled">
          <PlanningRow
            icon={<NavGoalsAsset color={colors.textMuted} width={19} height={19} />}
            label="No goal"
            value=""
            selected={!draftGoalId}
            showChevron={false}
            onPress={() => {
              setDraftGoalId(null);
              setMode("inspector");
              setGoalQuery("");
              Keyboard.dismiss();
              haptic.selection();
            }}
          />
          {filteredGoals.map((goal) => (
            <PlanningRow
              key={goal.id}
              icon={<NavGoalsAsset color={colors.accent} width={19} height={19} />}
              label={goal.text}
              value=""
              selected={draftGoalId === goal.id}
              showChevron={false}
              onPress={() => {
                setDraftGoalId(goal.id);
                setMode("inspector");
                setGoalQuery("");
                Keyboard.dismiss();
                haptic.selection();
              }}
            />
          ))}
          {filteredGoals.length === 0 ? (
            <Text style={styles.emptySearch}>No Goals match “{goalQuery.trim()}”.</Text>
          ) : null}
        </ScrollViewWithScrollbar>
      </>
    );

    const renderDetails = () => (
      <>
        {renderPickerHeader("Task details")}
        <ScrollViewWithScrollbar contentContainerStyle={styles.pickerContent}>
          <View style={styles.detailsCard}>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Created</Text>
              <Text style={styles.detailValue}>{formatTimestamp(currentTask?.createdAt) ?? "Unknown"}</Text>
            </View>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Last updated</Text>
              <Text style={styles.detailValue}>{formatTimestamp(currentTask?.updatedAt) ?? "Unknown"}</Text>
            </View>
            {currentTask?.completedAt ? (
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Completed</Text>
                <Text style={styles.detailValue}>{formatTimestamp(currentTask.completedAt)}</Text>
              </View>
            ) : null}
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Captured in</Text>
              <Text style={styles.detailValue}>{initialDraft?.deadline ? "Timeline" : "Inbox"}</Text>
            </View>
          </View>
        </ScrollViewWithScrollbar>
      </>
    );

    const renderInspector = () => (
      <>
        {renderUtilityHeader()}
        <ScrollViewWithScrollbar
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.titleBlock}>
            {titleEditing && !completed ? (
              <TaskImagePasteInput
                imagePasteEnabled={visible && !saving && !!onSelectTaskImage}
                pasteSession={taskId ?? undefined}
                onPasteImage={pasteTaskImage}
                onPasteError={setError}
                value={title}
                onChangeText={(value) => {
                  setTitle(value);
                  setError(null);
                }}
                placeholder="Task title"
                placeholderTextColor={colors.textMuted}
                accessibilityLabel="Task title"
                autoFocus
                returnKeyType="done"
                onSubmitEditing={() => setTitleEditing(false)}
                onBlur={() => setTitleEditing(false)}
                style={styles.titleInput}
              />
            ) : (
              <Pressable
                disabled={completed}
                onPress={() => setTitleEditing(true)}
                accessibilityRole={completed ? undefined : "button"}
                accessibilityLabel={completed ? undefined : "Edit task title"}
                style={({ pressed }) => [styles.titlePressable, pressed && !completed && styles.pressed]}
              >
                <Text style={styles.titleText}>{title || "Untitled task"}</Text>
                {!completed ? <PencilIcon color={colors.textMuted} size={17} /> : null}
              </Pressable>
            )}
            <Text style={[styles.statusLine, completed && { color: colors.success }]}>
              {statusLabel(taskState, deadline, currentTask?.completedAt)}
            </Text>
          </View>

          <View style={styles.notesSection}>
            <Text style={styles.sectionLabel}>Notes</Text>
            {notesEditing && !completed ? (
              <TaskImagePasteInput
                imagePasteEnabled={visible && !saving && !!onSelectTaskImage}
                pasteSession={taskId ?? undefined}
                onPasteImage={pasteTaskImage}
                onPasteError={setError}
                value={description}
                onChangeText={setDescription}
                placeholder="Add notes"
                placeholderTextColor={colors.textMuted}
                accessibilityLabel="Task notes"
                autoFocus
                multiline
                textAlignVertical="top"
                onBlur={() => setNotesEditing(false)}
                style={styles.notesInput}
              />
            ) : (
              <Pressable
                disabled={completed}
                onPress={() => setNotesEditing(true)}
                accessibilityRole={completed ? undefined : "button"}
                accessibilityLabel={completed ? undefined : "Edit task notes"}
                style={({ pressed }) => [styles.notesPreview, pressed && !completed && styles.pressed]}
              >
                <Text
                  style={[styles.notesText, !description && styles.emptyValue]}
                  numberOfLines={description ? 3 : 1}
                >
                  {description || "Add notes"}
                </Text>
              </Pressable>
            )}
          </View>

          {currentTask && (!completed || currentTask.imageCollection?.active.length || currentTask.imageCollection?.recoverable?.length) ? (
            <View style={styles.imagesSection}>
              <Text style={styles.sectionLabel}>Visual reference</Text>
              <TaskImageFilmstrip
                surface="edit"
                images={taskImages}
                recoverable={currentTask.imageCollection?.recoverable ?? []}
                resolveDelivery={resolveTaskImage}
                onRetry={onRetryTaskImage
                  ? (taskImageId) => {
                      const applyRetryState = (state: TaskImageRetryState) => {
                        setCurrentTask((previous) => {
                          if (!previous?.imageCollection) return previous;
                          return {
                            ...previous,
                            imageCollection: {
                              ...previous.imageCollection,
                              active: previous.imageCollection.active.map((image) => (
                                image.taskImageId === state.taskImageId
                                  ? { ...image, ...state }
                                  : image
                              )),
                            },
                          };
                        });
                      };
                      void Promise.resolve(onRetryTaskImage({
                        taskId: currentTask._id,
                        taskImageId,
                        attempt: taskImages.find((image) => image.taskImageId === taskImageId)?.attempt,
                        failure: taskImages.find((image) => image.taskImageId === taskImageId)?.failure,
                        onState: applyRetryState,
                      })).then((state) => {
                        if (state) applyRetryState(state);
                      });
                    }
                  : undefined}
                onSelectSource={!completed && onSelectTaskImage
                  ? attachTaskImage
                  : undefined}
                onCaptionChange={!completed && onCaptionTaskImage ? saveTaskImageCaption : undefined}
                onReorder={!completed && onReorderTaskImages
                  ? (orderedTaskImageIds) => {
                      setCurrentTask((previous) => previous ? {
                        ...previous,
                        imageCollection: {
                          ...(previous.imageCollection ?? { revision: 0, observedAt: Date.now(), recoverable: [] }),
                          active: orderedTaskImageIds.flatMap((taskImageId, position) => {
                            const image = (previous.imageCollection?.active ?? []).find((entry) => entry.taskImageId === taskImageId);
                            return image ? [{ ...image, position }] : [];
                          }),
                        },
                      } : previous);
                    }
                  : undefined}
                onRemove={!completed && onRemoveTaskImage
                  ? (taskImageId) => {
                      void (async () => {
                        try {
                          const result = await onRemoveTaskImage({
                            taskId: currentTask._id,
                            taskImageId,
                            orderedTaskImageIds: [...(currentTask.imageCollection?.active ?? [])]
                              .sort((left, right) => left.position - right.position)
                              .map((image) => image.taskImageId),
                            expectedRevision: currentTask.imageCollection?.revision ?? 0,
                          });
                          if (!result) return;
                          const { stale: _, ...imageCollection } = result;
                          const mergedCollection = mergeTaskImageOrder(imageCollection, orderedTaskImageIds(currentTask.imageCollection));
                          setCurrentTask((previous) => previous ? { ...previous, imageCollection: mergedCollection } : previous);
                          setInitialImageOrder(orderedTaskImageIds(imageCollection));
                          imageRevision.current = undefined;
                        } catch {
                          setError("Couldn’t remove Task image. Try again.");
                        }
                      })();
                    }
                  : undefined}
                onRestore={!completed && onRestoreTaskImage
                  ? (taskImageId, replaceTaskImageId) => {
                      void (async () => {
                        try {
                          const result = await onRestoreTaskImage({
                            taskId: currentTask._id,
                            taskImageId,
                            replaceTaskImageId,
                            expectedRevision: currentTask.imageCollection?.revision ?? 0,
                          });
                          if (!result) return;
                          const { stale: _, ...imageCollection } = result;
                          setCurrentTask((previous) => previous ? { ...previous, imageCollection } : previous);
                        } catch {
                          setError("Couldn’t restore Task image. Try again.");
                        }
                      })();
                    }
                  : undefined}
              />
            </View>
          ) : null}

          <View style={styles.planningSection}>
            <Text style={styles.sectionLabel}>Planning</Text>
            <View style={styles.planningCard}>
              <PlanningRow
                icon={<CalendarIcon color={colors.textSecondary} size={18} />}
                label="When"
                value={planningWhen}
                onPress={completed ? undefined : () => setMode("when")}
              />
              <PlanningRow
                icon={<View style={[styles.priorityDot, { backgroundColor: priorityDotColor(priority) }]} />}
                label="Priority"
                value={planningPriority}
                valueColor={priority ? priorityDotColor(priority) : undefined}
                onPress={completed ? undefined : () => setMode("priority")}
              />
              <PlanningRow
                icon={<NavGoalsAsset color={draftGoalId ? colors.accent : colors.textMuted} width={18} height={18} />}
                label="Goal"
                value={planningGoal}
                onPress={completed ? undefined : () => {
                  setGoalQuery("");
                  setMode("goal");
                }}
              />
            </View>
          </View>

          {completed ? (
            <View style={styles.readOnlyNotice}>
              <InfoCircleIcon color={colors.textMuted} size={16} />
              <Text style={styles.readOnlyText}>Editing is available after you reopen this task.</Text>
            </View>
          ) : null}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
        </ScrollViewWithScrollbar>
      </>
    );

    const renderFooter = () => {
      if (!taskId) return null;
      if (mode === "when" && timeDraft) {
        const canApplyTime = editedTime !== null && Boolean(editedTime || time);
        const applyLabel = editedTime ? `Use ${formatTime12h(editedTime)}` : time && editedTime === "" ? "Use date only" : "Use time";
        return (
          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
            <Pressable
              accessibilityRole="button"
              onPress={cancelTimeEdit}
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
            >
              <Text style={styles.secondaryButtonText}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !canApplyTime }}
              disabled={!canApplyTime}
              onPress={() => {
                if (editedTime === null) return;
                haptic.selection();
                setTime(editedTime);
                setError(null);
                cancelTimeEdit();
                setMode("inspector");
              }}
              style={({ pressed }) => [styles.primaryButton, !canApplyTime && styles.primaryButtonDisabled, pressed && styles.pressed]}
            >
              <Text style={[styles.primaryButtonText, !canApplyTime && styles.primaryButtonTextDisabled]}>{applyLabel}</Text>
            </Pressable>
          </View>
        );
      }
      if (hasUnsavedChanges) {
        return (
          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
            <Pressable
              onPress={restoreInitialDraft}
              accessibilityRole="button"
              accessibilityLabel="Discard changes"
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
            >
              <Text style={styles.secondaryButtonText}>Discard</Text>
            </Pressable>
            <Pressable
              onPress={() => void handleSave()}
              disabled={!canSave}
              accessibilityRole="button"
              accessibilityLabel={saving ? "Saving changes" : "Save changes"}
              style={({ pressed }) => [
                styles.primaryButton,
                !canSave && styles.primaryButtonDisabled,
                pressed && canSave && styles.pressed,
              ]}
            >
              <Text style={[styles.primaryButtonText, !canSave && styles.primaryButtonTextDisabled]}>
                {saving ? "Saving…" : "Save changes"}
              </Text>
            </Pressable>
          </View>
        );
      }

      if (completed) {
        return onReopen ? (
          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
            <Pressable
              onPress={() => {
                onReopen(taskId);
                closeModal();
              }}
              accessibilityRole="button"
              accessibilityLabel="Reopen task"
              style={({ pressed }) => [styles.primaryButton, styles.singleFooterButton, pressed && styles.pressed]}
            >
              <Text style={styles.primaryButtonText}>Reopen task</Text>
            </Pressable>
          </View>
        ) : null;
      }

      return (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
          <Pressable
            onPress={() => {
              if (taskState === "timeline") {
                // Same shape as Complete: apply immediately. Staging a blank
                // deadline and waiting for Save was easy to miss, and Save used
                // to drop the clear when it sent undefined through Convex.
                if (onUnschedule) {
                  onUnschedule(taskId);
                  closeModal();
                  return;
                }
                setDeadline("");
                setTime("");
                haptic.selection();
              } else {
                setMode("when");
              }
            }}
            accessibilityRole="button"
            accessibilityLabel={taskState === "timeline" ? "Move task to Inbox" : "Schedule task"}
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryButtonText}>
              {taskState === "timeline" ? "Move to Inbox" : "Schedule"}
            </Text>
          </Pressable>
          {onComplete ? (
            <Pressable
              onPress={() => {
                onComplete(taskId);
                closeModal();
              }}
              accessibilityRole="button"
              accessibilityLabel="Complete task"
              style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
            >
              <Text style={styles.primaryButtonText}>Complete</Text>
            </Pressable>
          ) : null}
        </View>
      );
    };

    return (
      <Modal
        visible={visible}
        transparent
        animationType={reducedMotion ? "none" : "slide"}
        statusBarTranslucent
        onRequestClose={() => void requestClose()}
      >
        <GestureHandlerRootView style={styles.gestureRoot}>
          <KeyboardAvoidingView
            behavior="padding"
            automaticOffset
            style={[styles.overlay, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}
          >
            <BlurView
              intensity={38}
              tint={getThemeRuntimeSnapshot().appearance === "dark" ? "dark" : "light"}
              style={StyleSheet.absoluteFill}
            />
            <Pressable
              accessibilityLabel="Dismiss"
              accessibilityRole="button"
              style={StyleSheet.absoluteFill}
              onPress={() => void requestClose()}
            />
            <View style={styles.card} accessibilityViewIsModal>
              <Animated.View
                style={[
                  styles.screenTransition,
                  {
                    opacity: screenTransition,
                    transform: [{
                      translateX: screenTransition.interpolate({
                        inputRange: [0, 1],
                        outputRange: [mode === "inspector" ? -28 : 28, 0],
                      }),
                    }],
                  },
                ]}
              >
                {mode === "inspector"
                  ? renderInspector()
                  : mode === "when"
                    ? renderWhenPicker()
                    : mode === "priority"
                      ? renderPriorityPicker()
                      : mode === "goal"
                        ? renderGoalPicker()
                        : renderDetails()}
              </Animated.View>
              {renderFooter()}
            </View>
          </KeyboardAvoidingView>
        </GestureHandlerRootView>

        {showDatePicker ? (
          <ThemedDatePicker
            key={deadline || "today"}
            visible
            value={deadline || undefined}
            onSelect={(value) => {
              setShowDatePicker(false);
              chooseDeadline(value);
            }}
            onClose={() => setShowDatePicker(false)}
          />
        ) : null}
      </Modal>
    );
  },
);

const styles = createThemedStyles({
  gestureRoot: { flex: 1 },
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    alignItems: "center",
    paddingHorizontal: spacing.md,
    paddingTop: spacing.section,
  },
  card: {
    width: "100%",
    maxWidth: 480,
    maxHeight: "92%",
    backgroundColor: colors.bgCard,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  screenTransition: { flexShrink: 1 },
  pressed: { opacity: 0.68 },
  handleBar: {
    width: 36,
    height: 4,
    borderRadius: radii.full,
    backgroundColor: colors.border,
    alignSelf: "center",
    marginTop: spacing.sm,
  },
  utilityHeader: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
  },
  pickerHeader: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  utilityLabel: {
    ...typography.micro,
    color: colors.textSecondary,
    letterSpacing: 0.8,
  },
  moreGlyph: {
    ...typography.title,
    color: colors.textPrimary,
    letterSpacing: 1,
    transform: [{ rotate: "90deg" }],
  },
  pickerTitle: {
    ...typography.title,
    color: colors.textPrimary,
  },
  overflowMenu: {
    position: "absolute",
    top: 58,
    right: spacing.md,
    zIndex: 20,
    elevation: 8,
    minWidth: 190,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgFloating,
    overflow: "hidden",
  },
  menuItem: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  menuItemText: {
    ...typography.bodyMd,
    color: colors.textPrimary,
  },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xl,
    gap: spacing.xl,
  },
  imagesSection: {
    gap: spacing.sm,
  },
  titleBlock: { gap: spacing.xs },
  titlePressable: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  titleText: {
    flex: 1,
    ...typography.headline,
    color: colors.textPrimary,
  },
  titleInput: {
    minHeight: 44,
    ...typography.headline,
    color: colors.textPrimary,
    paddingHorizontal: 0,
    paddingVertical: spacing.xs,
    borderBottomWidth: 2,
    borderBottomColor: colors.accent,
  },
  statusLine: {
    ...typography.micro,
    color: colors.accent,
    letterSpacing: 0.7,
  },
  notesSection: { gap: spacing.sm },
  sectionLabel: {
    ...typography.bodyMd,
    color: colors.textPrimary,
    fontWeight: "600",
  },
  notesPreview: {
    minHeight: 58,
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.bgInput,
  },
  notesText: {
    ...typography.bodyMd,
    color: colors.textSecondary,
    lineHeight: 20,
  },
  emptyValue: { color: colors.textMuted },
  notesInput: {
    minHeight: 96,
    maxHeight: 180,
    ...typography.bodyMd,
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.bgInput,
  },
  planningSection: { gap: spacing.sm },
  planningCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgSurface,
    overflow: "hidden",
  },
  planningRow: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  planningIcon: {
    width: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  planningLabel: {
    ...typography.bodyMd,
    color: colors.textPrimary,
  },
  planningValue: {
    flex: 1,
    textAlign: "right",
    ...typography.bodyMd,
    color: colors.textSecondary,
  },
  priorityDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  readOnlyNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  readOnlyText: {
    flex: 1,
    ...typography.bodyMd,
    color: colors.textMuted,
  },
  errorText: {
    ...typography.bodyMd,
    color: colors.error,
  },
  footer: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.bgCard,
  },
  secondaryButton: {
    flex: 1,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgSurface,
  },
  secondaryButtonText: {
    ...typography.bodyMd,
    color: colors.textPrimary,
    fontWeight: "600",
  },
  primaryButton: {
    flex: 1,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    borderRadius: radii.lg,
    backgroundColor: colors.accent,
  },
  singleFooterButton: { flex: 1 },
  primaryButtonDisabled: { backgroundColor: colors.border },
  primaryButtonText: {
    ...typography.bodyMd,
    color: colors.textInverse,
    fontWeight: "700",
  },
  primaryButtonTextDisabled: { color: colors.textMuted },
  pickerContent: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: spacing.lg,
  },
  inlinePickerContent: { paddingVertical: spacing.sm, gap: spacing.sm },
  optionGroup: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgSurface,
    overflow: "hidden",
  },
  clearSchedule: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  inlineClearSchedule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.borderSubtle },
  clearScheduleText: {
    ...typography.bodyMd,
    color: colors.error,
  },
  schedulePreview: {
    padding: spacing.md,
    gap: spacing.xs,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.accentSoft,
    backgroundColor: colors.accentDim,
  },
  sectionKicker: {
    ...typography.micro,
    color: colors.accent,
    letterSpacing: 0.7,
  },
  previewValue: {
    ...typography.title,
    color: colors.textPrimary,
  },
  previewDetail: {
    ...typography.bodyMd,
    color: colors.textMuted,
  },
  helperText: {
    ...typography.bodyMd,
    color: colors.textMuted,
  },
  searchWrap: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
  },
  goalList: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.sm,
  },
  emptySearch: {
    ...typography.bodyMd,
    color: colors.textMuted,
    textAlign: "center",
    paddingVertical: spacing.xl,
  },
  detailsCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgSurface,
    overflow: "hidden",
  },
  detailRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  detailLabel: {
    ...typography.micro,
    color: colors.textMuted,
  },
  detailValue: {
    flex: 1,
    textAlign: "right",
    ...typography.bodyMd,
    color: colors.textPrimary,
  },
});
