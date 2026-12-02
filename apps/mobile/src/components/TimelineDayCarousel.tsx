/**
 * TimelineDayCarousel — the Timeline's "comfortable" layout (PRD:
 * docs/prd/mobile-timeline-comfortable-carousel.md).
 *
 * A horizontal peek carousel of day cards: each day with tasks is one card
 * ~88% of screen width with the next day peeking in, snap paging per card.
 * Overdue collapses into a single muted leftmost card with the same "Review"
 * door as compact mode. Rows are slim (checkbox, title, goal chip, priority);
 * per-row swipe actions are always disabled here — horizontal drags belong to
 * the carousel.
 *
 * Done lifecycle: a checked row settles in place for a beat (still
 * uncheckable), then leaves the open list. Done means "finished today", so
 * only the Today card has a "Done · N" section, holding everything completed
 * today whatever its deadline, newest first. Reopening one sends it back to
 * its day's open list.
 *
 * Day-clear rule: completing the last task on the viewed card does not remove
 * the card. It shows a quiet "Day clear" badge above its Done section until
 * the user swipes away or leaves the tab.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import {
  type FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { FlatListWithScrollbar } from "./FlatListWithScrollbar";
import { ScrollViewWithScrollbar } from "./ScrollViewWithScrollbar";
import Animated, {
  Extrapolation,
  FadeOut,
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { colors, fonts, motion, radii, shadow, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";
import { goalPillFor, priorityPillFor, progressPillFor } from "../theme/pills";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { MobileTask } from "./TaskCard";
import {
  AlertCircleIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  StarIcon,
  SyncLoopIcon,
} from "./UiIcons";
import { dateLabel, weekdayDate } from "../lib/dates";
import { formatTime12h } from "../lib/task-form";
import { buildDayCards, cardKey, type DayCarouselCard } from "../lib/timelineCarousel";
import { DayStripTrigger, DayStripWeek } from "./TimelineDayStrip";
import { TimelineDoneSection } from "./TimelineDoneSection";
import { DONE_HOLD_MAX_MS, DONE_SETTLE_MS, doneTasksForDay } from "../lib/timelineDone";
import { compareTaskOrder, compareTasksWithinDay } from "../lib/taskLifecycle";
import { ThemedDatePicker } from "./ThemedDatePicker";
import { LaterDatesSkeleton } from "./LoadingSkeleton";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { useUserPreferences } from "../hooks/useUserPreferences";

type TimelineDayCarouselProps = {
  sections: [string, MobileTask[]][];
  today: string;
  tomorrow: string;
  isRefreshing: boolean;
  tabBarHeight: number;
  onRefresh: () => Promise<void>;
  overdueCount?: number;
  completedTasks?: MobileTask[];
  onTriageOverdue?: (
    taskId: string,
    target: "today" | "tomorrow" | "week" | "drop" | { date: string }
  ) => void;
  onRescheduleAllGoals?: () => void;
  onCompleteTask?: (id: Id<"tasks">) => void;
  onReopenTask?: (id: Id<"tasks">) => void;
  onEditTask?: (task: MobileTask) => void;
  getGoalName?: (taskId: string) => string | undefined;
  /** Rendered when no cards exist — same empty state as compact mode. */
  emptyComponent: JSX.Element;
  /** Present until later dates are requested; called at the end of the axis. */
  onNeedLaterDates?: () => void;
  isLaterDatesLoading?: boolean;
};

/** Trailing placeholder standing in for dates that are not loaded yet. */
const LATER_CARD_KEY = "later";
type CarouselItem = DayCarouselCard | { kind: "later" };
const itemKey = (item: CarouselItem) => (item.kind === "later" ? LATER_CARD_KEY : cardKey(item));

/** Card takes ~85% of the window so the next day peeks at the trailing edge. */
const CARD_WIDTH_RATIO = 0.85;
const CARD_GAP = spacing.md;

// Focus-scale swipe: transforms are pure functions of scroll position — the
// centered card sits at identity, neighbors ease down to these floors. No
// event-driven arrival animation (it can never desync from the gesture).
const FOCUS_SCALE_MIN = 0.94;
const FOCUS_OPACITY_MIN = 0.8;

// ─── Slim task row ──────────────────────────────────────────────────────────

type SlimTaskRowProps = {
  task: MobileTask;
  completed: boolean;
  goalName?: string;
  onToggle?: (task: MobileTask, completed: boolean) => void;
  /** Keeps the checkbox in place but inert, e.g. while a snapshot is shown. */
  toggleDisabled?: boolean;
  onPress?: (task: MobileTask) => void;
  /** A row in the Done fold: checked, but keeps the open card's pills, time
   *  and title so the fold reads as the same cards, only further down. */
  keepDetails?: boolean;
};

function SlimTaskRow({
  task,
  completed,
  goalName,
  onToggle,
  toggleDisabled = false,
  onPress,
  keepDetails = false,
}: SlimTaskRowProps) {
  const toggleOff = toggleDisabled || !onToggle;
  // Only the checkbox shows "done" in the fold; everything else stays as is.
  const hideDetails = completed && !keepDetails;
  const { prefs } = useUserPreferences();
  const reducedMotion = useReducedMotion();
  const compactDensity = prefs.density === "compact";
  const priority = task.priority ? priorityPillFor(task.priority) : null;
  const timeLabel = task.time && !hideDetails ? formatTime12h(task.time) : null;
  const goalPill = goalName ? goalPillFor(goalName) : null;
  const showPriority = Boolean(priority) && !hideDetails;
  const hasMetaRow = Boolean(goalPill && !hideDetails) || Boolean(timeLabel);

  // Body cross-fades to its done style in place when held-complete lands.
  const bodyOpacity = useSharedValue(1);
  const prevCompleted = useRef<boolean | null>(null);
  useEffect(() => {
    const prev = prevCompleted.current;
    prevCompleted.current = completed;
    if (prev === null || prev === completed || reducedMotion) return;
    bodyOpacity.set(
      withSequence(
        withTiming(0.35, { duration: 70 }),
        withTiming(1, { duration: motion.duration.fast })
      )
    );
  }, [bodyOpacity, completed, reducedMotion]);
  const bodyAnimStyle = useAnimatedStyle(() => ({ opacity: bodyOpacity.value }));
  const hasDescription = Boolean(task.description) && !hideDetails;
  // Always rendered so the row keeps the same width whether or not actions are
  // wired yet; the skeleton reserves this slot too.
  const checkbox = (
    <Pressable
      onPress={(event) => {
        event.stopPropagation();
        onToggle?.(task, completed);
      }}
      disabled={toggleOff}
      hitSlop={4}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: completed, disabled: toggleOff }}
      accessibilityLabel={`Mark ${task.title} ${completed ? "incomplete" : "complete"}`}
      style={({ pressed }) => [
        styles.rowCheckboxHit,
        pressed && !toggleOff && styles.rowCheckboxPressed,
      ]}
    >
      <View
        style={[
          styles.rowCheckbox,
          completed && styles.rowCheckboxCompleted,
          toggleOff && styles.rowCheckboxDisabled,
        ]}
      >
        {completed ? <CheckIcon size={15} color={colors.textInverse} strokeWidth={2.4} /> : null}
      </View>
    </Pressable>
  );

  return (
    <Pressable
      onPress={onPress ? () => onPress(task) : undefined}
      disabled={!onPress && !onToggle}
      style={({ pressed }) => [
        styles.taskCard,
        compactDensity && styles.rowCompact,
        pressed && onPress && styles.rowPressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={task.title}
      accessibilityHint="Double tap to edit."
    >
      {checkbox}

      <Animated.View style={[styles.rowBody, bodyAnimStyle]}>
        <View style={styles.titleLine}>
          <Text
            style={[styles.rowTitle, hideDetails && styles.rowTitleDone]}
            numberOfLines={hasDescription ? 1 : 2}
            ellipsizeMode="tail"
          >
            {task.title}
          </Text>
          {showPriority && priority ? (
            <View style={[styles.priorityPill, priority.container]}>
              <StarIcon color={priority.textColor} size={12} strokeWidth={2} />
              <Text style={[styles.priorityPillText, { color: priority.textColor }]}>
                {priority.label}
              </Text>
            </View>
          ) : null}
        </View>
        {hasDescription ? (
          <Text style={styles.rowDescription} numberOfLines={1} ellipsizeMode="tail">
            {task.description}
          </Text>
        ) : null}
        {hasMetaRow ? (
          <View style={styles.rowMeta}>
            {goalName && goalPill && !hideDetails ? (
              <View style={[styles.goalPill, goalPill.container]}>
                <Text
                  style={[styles.goalPillText, { color: goalPill.textColor }]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {goalName}
                </Text>
              </View>
            ) : null}
            {timeLabel ? (
              <View style={styles.metaGroup}>
                <ClockIcon color={colors.textMuted} size={13} strokeWidth={1.7} />
                <Text style={styles.metaText}>{timeLabel}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </Animated.View>

      {/* Reserved even when inert, so the title keeps the same width. */}
      <View style={styles.rowChevron}>
        {onPress ? <ChevronRightIcon color={colors.textMuted} size={17} strokeWidth={1.8} /> : null}
      </View>
    </Pressable>
  );
}

// ─── Day-clear header ───────────────────────────────────────────────────────

/** The reward moment: badge + title enter with a gentle scale-fade after a
 *  short beat, so the state change reads as earned rather than a flash.
 *  Mounted only when the day empties, so a mount-time animation suffices. */
function DayClearHeader() {
  const reducedMotion = useReducedMotion();
  const enter = useSharedValue(0);
  useEffect(() => {
    if (reducedMotion) {
      enter.set(1);
      return;
    }
    enter.set(withDelay(250, withSpring(1, { damping: 14, stiffness: 200 })));
  }, [enter, reducedMotion]);
  const enterStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(1, enter.value)),
    transform: [{ scale: 0.8 + 0.2 * enter.value }],
  }));

  return (
    <Animated.View style={[styles.dayClearWrap, enterStyle]}>
      <View style={styles.dayClearBadge}>
        <CheckIcon size={18} color={colors.success} strokeWidth={2.4} />
      </View>
      <Text style={styles.dayClearTitle}>Day clear</Text>
    </Animated.View>
  );
}

// ─── Day card ───────────────────────────────────────────────────────────────

type DayCardViewProps = {
  dateKey: string;
  tasks: MobileTask[];
  isCurrent: boolean;
  today: string;
  tomorrow: string;
  justCompleted: Record<string, MobileTask>;
  /** Just-checked task ids still settling in place before they move to Done. */
  settlingIds: ReadonlySet<string>;
  completedTasks: MobileTask[];
  isRefreshing: boolean;
  onRefresh: () => Promise<void>;
  onToggle?: (task: MobileTask, completed: boolean) => void;
  toggleDisabled?: boolean;
  onEditTask?: (task: MobileTask) => void;
  getGoalName?: (taskId: string) => string | undefined;
  /** Collapsed week-nav handle under the title (viewed card only). */
  weekTrigger?: ReactNode;
  /** Expanded week panel under the card header (viewed card only). */
  weekPanel?: ReactNode;
};

function DayCardView({
  dateKey,
  tasks,
  isCurrent,
  today,
  tomorrow,
  justCompleted,
  settlingIds,
  completedTasks,
  isRefreshing,
  onRefresh,
  onToggle,
  toggleDisabled,
  onEditTask,
  getGoalName,
  weekTrigger,
  weekPanel,
}: DayCardViewProps) {
  const label = dateLabel(dateKey, today, tomorrow);
  const isToday = dateKey === today;

  // A just-checked task settles in place (checked) for a beat so a mistap is
  // easy to undo, then moves down into the Done section. Held completions
  // only bridge the viewed card until the server's completed list catches up.
  const liveIds = useMemo(() => new Set(tasks.map((t) => String(t._id))), [tasks]);
  const held = useMemo(
    () => (isCurrent ? Object.values(justCompleted).filter((task) => task.deadline === dateKey) : []),
    [dateKey, isCurrent, justCompleted]
  );
  const heldIds = useMemo(() => new Set(held.map((task) => String(task._id))), [held]);
  // A held task that finished settling leaves the open list even if live data
  // still lists it, so a slow mutation or refresh can't revert the row.
  const liveOpen = useMemo(
    () =>
      tasks.filter((task) => {
        const id = String(task._id);
        return !heldIds.has(id) || settlingIds.has(id);
      }),
    [heldIds, settlingIds, tasks]
  );
  const settling = useMemo(
    () => held.filter((task) => settlingIds.has(String(task._id)) && !liveIds.has(String(task._id))),
    [held, liveIds, settlingIds]
  );
  const rows = useMemo(() => {
    if (settling.length === 0) return liveOpen;
    // Same order as the live Timeline, so a settling row keeps its slot.
    return [...liveOpen, ...settling].sort(
      (a, b) => compareTasksWithinDay(a, b) || compareTaskOrder(a, b)
    );
  }, [liveOpen, settling]);
  const doneTasks = useMemo(() => {
    const inOpenList = new Set(rows.map((task) => String(task._id)));
    return doneTasksForDay(dateKey, today, completedTasks, held, inOpenList);
  }, [completedTasks, dateKey, held, rows, today]);

  const isDayClear = rows.length === 0;
  const settlingCount = rows.filter((task) => {
    const id = String(task._id);
    return heldIds.has(id) && settlingIds.has(id);
  }).length;
  const openCount = rows.length - settlingCount;
  const completedCount = doneTasks.length + settlingCount;
  const totalCount = rows.length + doneTasks.length;
  const progressPill = progressPillFor(completedCount);

  return (
    <View
      style={[styles.card, isToday && styles.cardToday]}
      accessibilityLabel={`${label}, ${openCount} ${openCount === 1 ? "task" : "tasks"}`}
    >
      <View style={styles.cardHeader}>
        <View style={styles.cardHeaderText}>
          <View style={styles.cardLabelRow}>
            <CalendarIcon
              color={isToday ? colors.accent : colors.textMuted}
              size={18}
              strokeWidth={1.8}
            />
            <Text style={[styles.cardLabel, isToday && styles.cardLabelToday]}>{label}</Text>
          </View>
          {weekTrigger}
        </View>
        {isToday ? (
          <View style={styles.progressBlock} accessibilityLabel={`${completedCount} of ${totalCount} done`}>
            <View style={[styles.progressPill, progressPill.container]}>
              <CheckIcon color={progressPill.textColor} size={16} strokeWidth={2.4} />
              <Text style={[styles.progressPillText, { color: progressPill.textColor }]}>
                {completedCount} of {totalCount}
              </Text>
            </View>
            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  { width: totalCount > 0 ? `${Math.round((completedCount / totalCount) * 100)}%` : "0%" },
                ]}
              />
            </View>
          </View>
        ) : (
          <Text style={styles.cardCount}>
            {openCount} {openCount === 1 ? "task" : "tasks"}
          </Text>
        )}
      </View>

      {weekPanel}

      <FlatListWithScrollbar<MobileTask>
        data={rows}
        keyExtractor={(task) => String(task._id)}
        nestedScrollEnabled
        contentContainerStyle={styles.cardListContent}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => void onRefresh()}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.bgCard}
          />
        }
        ListHeaderComponent={isDayClear ? <DayClearHeader /> : null}
        ListFooterComponent={
          <TimelineDoneSection
            key={dateKey}
            tasks={doneTasks}
            renderTask={(task) => (
              <SlimTaskRow
                task={task}
                completed
                keepDetails
                goalName={getGoalName?.(String(task._id))}
                onToggle={onToggle}
                toggleDisabled={toggleDisabled}
                onPress={onEditTask}
              />
            )}
          />
        }
        renderItem={({ item }) => (
          <SlimTaskRow
            task={item}
            completed={!liveIds.has(String(item._id)) || settlingIds.has(String(item._id))}
            goalName={getGoalName?.(String(item._id))}
            onToggle={onToggle}
            toggleDisabled={toggleDisabled}
            onPress={onEditTask}
          />
        )}
      />
    </View>
  );
}

// ─── Overdue card ───────────────────────────────────────────────────────────

function OverdueCard({
  tasks,
  today,
  getGoalName,
  onCompleteTask,
  onEditTask,
  onTriage,
  onRescheduleAllGoals,
}: {
  tasks: MobileTask[];
  today: string;
  getGoalName?: (taskId: string) => string | undefined;
  onCompleteTask?: (id: Id<"tasks">) => void;
  onEditTask?: (task: MobileTask) => void;
  onTriage?: (
    taskId: string,
    target: "today" | "tomorrow" | "week" | "drop" | { date: string }
  ) => void;
  onRescheduleAllGoals?: () => void;
}) {
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [datePickerTaskId, setDatePickerTaskId] = useState<string | null>(null);
  const [completedTasks, setCompletedTasks] = useState<Record<string, MobileTask>>({});

  const visibleTasks = useMemo(() => {
    const liveIds = new Set(tasks.map((task) => String(task._id)));
    return [
      ...tasks,
      ...Object.values(completedTasks).filter((task) => !liveIds.has(String(task._id))),
    ];
  }, [completedTasks, tasks]);

  const overdueAge = (deadline: string | undefined) => {
    if (!deadline) return "No date";
    const start = new Date(`${deadline}T00:00:00`).getTime();
    const end = new Date(`${today}T00:00:00`).getTime();
    const days = Math.max(1, Math.round((end - start) / 86_400_000));
    return `${days}d late`;
  };

  return (
    <View style={[styles.card, styles.overdueCard]} accessibilityLabel={`${tasks.length} overdue`}>
      <View style={[styles.cardHeader, styles.overdueHeader]}>
        <View style={styles.cardHeaderText}>
          <View style={styles.overdueTitleRow}>
            <Text style={styles.overdueLabel}>Overdue</Text>
            <View style={styles.overdueCountPill}>
              <Text style={styles.overdueCountPillText}>
                {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
              </Text>
            </View>
          </View>
        </View>
      </View>

      <ScrollViewWithScrollbar
        nestedScrollEnabled
        contentContainerStyle={styles.overdueList}
      >
        {visibleTasks.map((task) => {
          const id = String(task._id);
          const isCompleted = Boolean(completedTasks[id]);
          const expanded = expandedTaskId === id;
          const goalName = getGoalName?.(id);
          const goalPill = goalName ? goalPillFor(goalName) : null;
          return (
            <Animated.View
              key={id}
              exiting={isCompleted ? FadeOut.duration(220) : undefined}
            >
              <View
                style={[
                  styles.overdueTask,
                  isCompleted && styles.overdueTaskCompleted,
                ]}
              >
                <View style={styles.overdueTaskTop}>
                  <Pressable
                    onPress={() => onEditTask?.(task)}
                    disabled={!onEditTask}
                    accessibilityRole={onEditTask ? "button" : undefined}
                    accessibilityLabel={onEditTask ? `Open ${task.title}` : undefined}
                    accessibilityHint={onEditTask ? "Double tap to edit." : undefined}
                    style={({ pressed }) => [
                      styles.overdueTaskMain,
                      pressed && onEditTask && styles.rowPressed,
                    ]}
                  >
                    <View
                      style={[styles.overdueIconTile, isCompleted && styles.overdueIconTileDone]}
                      accessibilityElementsHidden
                    >
                      {isCompleted ? (
                        <CheckIcon color={colors.success} size={18} strokeWidth={2.2} />
                      ) : (
                        <AlertCircleIcon color={colors.error} size={18} strokeWidth={1.8} />
                      )}
                    </View>
                    <View style={styles.overdueTaskText}>
                      <Text style={[styles.rowTitle, styles.overdueTaskTitle]} numberOfLines={2}>{task.title}</Text>
                    </View>
                  </Pressable>
                  {onCompleteTask && !isCompleted ? (
                    <Pressable
                      onPress={(event) => {
                        event.stopPropagation();
                        setCompletedTasks((current) => ({ ...current, [id]: task }));
                        onCompleteTask(task._id);
                        setTimeout(() => {
                          setCompletedTasks((current) => {
                            const next = { ...current };
                            delete next[id];
                            return next;
                          });
                        }, 900);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Complete ${task.title}`}
                      style={({ pressed }) => [styles.compactCompleteHit, pressed && styles.rowPressed]}
                    >
                      <View style={styles.compactCompleteVisual}>
                        <CheckIcon color={colors.success} size={14} strokeWidth={2.2} />
                        <Text style={styles.compactCompleteText}>Complete</Text>
                      </View>
                    </Pressable>
                  ) : null}
                </View>

              <View style={styles.overdueMetaRow}>
                {isCompleted ? (
                  <>
                    <CheckIcon color={colors.success} size={13} strokeWidth={2.4} />
                    <Text style={styles.overdueMetaText}>Completed</Text>
                  </>
                ) : (
                  <>
                    {goalName && goalPill ? (
                      <View
                        style={[styles.overdueGoalPill, goalPill.container]}
                      >
                        <Text
                          style={[styles.overdueGoalPillText, { color: goalPill.textColor }]}
                          numberOfLines={1}
                          ellipsizeMode="tail"
                        >
                          {goalName}
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.overdueNoGoalPill}>
                        <Text style={styles.overdueNoGoalPillText}>No goal</Text>
                      </View>
                    )}
                    <View style={styles.overdueAgePill}>
                      <SyncLoopIcon color={colors.deadline} size={12} strokeWidth={1.7} />
                      <Text style={styles.overdueAgePillText}>
                        {overdueAge(task.deadline)}
                      </Text>
                    </View>
                    {onTriage ? (
                      <Pressable
                        onPress={(event) => {
                          event.stopPropagation();
                          setExpandedTaskId((current) => current === id ? null : id);
                        }}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel={`Reschedule ${task.title}`}
                        accessibilityState={{ expanded }}
                        style={({ pressed }) => [
                          styles.overdueRescheduleAction,
                          pressed && styles.rowPressed,
                        ]}
                      >
                        <CalendarIcon color={colors.textSecondary} size={14} strokeWidth={1.8} />
                        <Text style={styles.overdueRescheduleText}>Reschedule</Text>
                        {expanded ? (
                          <ChevronUpIcon color={colors.textMuted} size={12} />
                        ) : (
                          <ChevronDownIcon color={colors.textMuted} size={12} />
                        )}
                      </Pressable>
                    ) : null}
                  </>
                )}
              </View>

              {onTriage && !isCompleted && expanded ? (
                <View style={styles.compactOptions}>
                  {(["today", "tomorrow", "week"] as const).map((target) => (
                    <Pressable
                      key={target}
                      onPress={(event) => {
                        event.stopPropagation();
                        setExpandedTaskId(null);
                        onTriage(id, target);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`${target === "week" ? "Weekend" : target[0].toUpperCase() + target.slice(1)} — ${task.title}`}
                      style={[
                        styles.compactOptionHit,
                        target === "today" && styles.compactOptionToday,
                        target === "tomorrow" && styles.compactOptionTomorrow,
                        target === "week" && styles.compactOptionWeekend,
                      ]}
                    >
                      <View style={styles.compactOptionVisual}>
                        {target === "today" ? (
                          <ClockIcon
                            color={target === "today" ? colors.accent : colors.warning}
                            size={16}
                            strokeWidth={1.8}
                          />
                        ) : (
                          <CalendarIcon color={colors.textMuted} size={16} strokeWidth={1.8} />
                        )}
                        <Text style={styles.compactOptionText}>
                          {target === "today" ? "Today" : target === "tomorrow" ? "Tomorrow" : "Weekend"}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                  <Pressable
                    onPress={(event) => {
                      event.stopPropagation();
                      setExpandedTaskId(null);
                      setDatePickerTaskId(id);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Pick a date for ${task.title}`}
                    style={[styles.compactOptionHit, styles.compactOptionPickDate]}
                  >
                    <View style={styles.compactOptionVisual}>
                      <CalendarIcon color={colors.textMuted} size={16} strokeWidth={1.8} />
                      <Text style={styles.compactOptionText}>Pick a date</Text>
                    </View>
                  </Pressable>
                </View>
              ) : null}
              </View>
            </Animated.View>
          );
        })}
        {onRescheduleAllGoals ? (
          <View style={styles.overdueFooter}>
            <Pressable
              onPress={onRescheduleAllGoals}
              accessibilityRole="button"
              accessibilityLabel="Reschedule all goals"
              style={({ pressed }) => [styles.overdueFooterAction, pressed && styles.rowPressed]}
            >
              <SyncLoopIcon color={colors.accent} size={14} strokeWidth={1.8} />
              <Text style={styles.overdueFooterText}>Reflow all</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollViewWithScrollbar>
      <ThemedDatePicker
         visible={datePickerTaskId !== null}
         minDate={today}
         confirmSelection
         onClose={() => setDatePickerTaskId(null)}
        onSelect={(date) => {
          if (datePickerTaskId) onTriage?.(datePickerTaskId, { date });
          setDatePickerTaskId(null);
        }}
      />
    </View>
  );
}

// ─── Focus-scale card shell ─────────────────────────────────────────────────

type CarouselCardShellProps = {
  index: number;
  interval: number;
  cardWidth: number;
  scrollX: SharedValue<number>;
  reducedMotion: boolean;
  children: ReactNode;
};

/** Wraps each card and derives scale/opacity from scroll position on the UI
 *  thread: identity when centered, easing to the focus floors one interval
 *  away. Reduced motion collapses to a rigid identity transform. */
function CarouselCardShell({
  index,
  interval,
  cardWidth,
  scrollX,
  reducedMotion,
  children,
}: CarouselCardShellProps) {
  const animatedStyle = useAnimatedStyle(() => {
    if (reducedMotion) return { transform: [{ scale: 1 }], opacity: 1 };
    const center = index * interval;
    const range = [center - interval, center, center + interval];
    return {
      transform: [
        {
          scale: interpolate(
            scrollX.value,
            range,
            [FOCUS_SCALE_MIN, 1, FOCUS_SCALE_MIN],
            Extrapolation.CLAMP
          ),
        },
      ],
      opacity: interpolate(
        scrollX.value,
        range,
        [FOCUS_OPACITY_MIN, 1, FOCUS_OPACITY_MIN],
        Extrapolation.CLAMP
      ),
    };
  });

  return (
    <Animated.View style={[{ width: cardWidth, marginRight: CARD_GAP }, animatedStyle]}>
      {children}
    </Animated.View>
  );
}

// ─── Carousel ───────────────────────────────────────────────────────────────

export function TimelineDayCarousel({
  sections,
  today,
  tomorrow,
  isRefreshing,
  tabBarHeight,
  onRefresh,
  overdueCount,
  completedTasks = [],
  onTriageOverdue,
  onRescheduleAllGoals,
  onCompleteTask,
  onReopenTask,
  onEditTask,
  getGoalName,
  emptyComponent,
  onNeedLaterDates,
  isLaterDatesLoading = false,
}: TimelineDayCarouselProps) {
  const reducedMotion = useReducedMotion();
  const { width: windowWidth } = useWindowDimensions();
  const cardWidth = Math.round(windowWidth * CARD_WIDTH_RATIO);
  const interval = cardWidth + CARD_GAP;

  const listRef = useRef<FlatList<CarouselItem>>(null);
  // Scroll offset mirrored to the UI thread — every swipe animation (focus
  // scale, worm) is a pure function of this value.
  const scrollX = useSharedValue(0);
  const scrollHandler = useAnimatedScrollHandler((event) => {
    scrollX.value = event.contentOffset.x;
  });
  const [current, setCurrent] = useState<{ key: string; index: number } | null>(null);
  const [justCompleted, setJustCompleted] = useState<Record<string, MobileTask>>({});
  const [settlingIds, setSettlingIds] = useState<ReadonlySet<string>>(() => new Set());
  // Held ids the server has listed as completed at least once.
  const [confirmedIds, setConfirmedIds] = useState<ReadonlySet<string>>(() => new Set());
  const settleTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const holdTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const settles = settleTimers.current;
    const holds = holdTimers.current;
    return () => {
      for (const timer of settles.values()) clearTimeout(timer);
      for (const timer of holds.values()) clearTimeout(timer);
      settles.clear();
      holds.clear();
    };
  }, []);
  const dropHold = useCallback((id: string) => {
    const timer = holdTimers.current.get(id);
    if (timer !== undefined) clearTimeout(timer);
    holdTimers.current.delete(id);
    setJustCompleted((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setConfirmedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);
  // Once the server has listed a completion, its data takes over from the
  // local hold, so a later reopen (the toast's Undo, another device) shows.
  // Confirmation is remembered because it can arrive and be undone while the
  // row is still settling.
  const serverCompleted = (id: string) => completedTasks.some((task) => String(task._id) === id);
  const newlyConfirmed = Object.keys(justCompleted).filter(
    (id) => !confirmedIds.has(id) && serverCompleted(id)
  );
  if (newlyConfirmed.length > 0) {
    setConfirmedIds((prev) => new Set([...prev, ...newlyConfirmed]));
  }
  const confirmedHolds = Object.keys(justCompleted).filter(
    (id) => !settlingIds.has(id) && (confirmedIds.has(id) || serverCompleted(id))
  );
  if (confirmedHolds.length > 0) {
    setJustCompleted((prev) => {
      const next = { ...prev };
      for (const id of confirmedHolds) delete next[id];
      return next;
    });
    setConfirmedIds((prev) => {
      const next = new Set(prev);
      for (const id of confirmedHolds) next.delete(id);
      return next;
    });
  }
  const endSettle = useCallback((id: string) => {
    const timer = settleTimers.current.get(id);
    if (timer !== undefined) clearTimeout(timer);
    settleTimers.current.delete(id);
    setSettlingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const releaseHold = useCallback(() => {
    for (const timer of settleTimers.current.values()) clearTimeout(timer);
    for (const timer of holdTimers.current.values()) clearTimeout(timer);
    settleTimers.current.clear();
    holdTimers.current.clear();
    setSettlingIds((prev) => (prev.size === 0 ? prev : new Set()));
    setJustCompleted({});
    setConfirmedIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);
  // Week accordion lives in the viewed card's header; closed by default.
  const [weekOpen, setWeekOpen] = useState(false);

  const heldDateKey =
    current && current.key !== "overdue" && current.key !== LATER_CARD_KEY ? current.key : null;
  // Done lives only on Today, so work finished today keeps Today's card.
  const hasDoneToday = completedTasks.length > 0;
  const { cards, landingIndex } = useMemo(
    () =>
      buildDayCards({
        sections,
        today,
        overdueCount,
        includeOverdueCard: Boolean(overdueCount),
        heldDateKey,
        doneDateKeys: hasDoneToday ? [today] : [],
      }),
    [sections, today, overdueCount, heldDateKey, hasDoneToday]
  );
  const hasLaterCard = onNeedLaterDates !== undefined || isLaterDatesLoading;
  const items = useMemo<CarouselItem[]>(
    () => (hasLaterCard && cards.length > 0 ? [...cards, { kind: "later" }] : cards),
    [cards, hasLaterCard]
  );
  const overdueTasks = useMemo(
    () => sections.flatMap(([dateKey, tasks]) => dateKey === "overdue" || dateKey < today ? tasks : []),
    [sections, today]
  );

  // Adopt the landing card once cards exist; afterwards, keep the current
  // card pinned when the axis shifts around it (new days inserting must not
  // move the card under the user's thumb). Guarded render-phase adjustment;
  // the scroll side-effect runs in the pinning effect below.
  let resolvedCurrent = current;
  if (cards.length === 0) {
    resolvedCurrent = null;
  } else if (current === null) {
    resolvedCurrent = { key: cardKey(cards[landingIndex]), index: landingIndex };
  } else {
    const index = items.findIndex((item) => itemKey(item) === current.key);
    if (index === -1) {
      // Day cards are held, so only two cards can vanish. Overdue falls back
      // home. The later placeholder gives way to the dates it stood for, and
      // the user stays on the first of them (or the last card if none came).
      const fallback = current.key === LATER_CARD_KEY
        ? Math.min(current.index, cards.length - 1)
        : Math.min(landingIndex, cards.length - 1);
      resolvedCurrent = { key: cardKey(cards[fallback]), index: fallback };
    } else if (index !== current.index) {
      resolvedCurrent = { key: current.key, index };
    }
  }
  if (resolvedCurrent !== current) setCurrent(resolvedCurrent);

  // True when the latest `current` change came from an actual scroll (user
  // swipe or the Today chip) — those must not be re-pinned, or the pin would
  // cut the snap/spring short.
  const scrollSettledRef = useRef(false);

  useEffect(() => {
    if (!current) return;
    if (scrollSettledRef.current) {
      scrollSettledRef.current = false;
      return;
    }
    listRef.current?.scrollToOffset({ offset: current.index * interval, animated: false });
    // Non-animated scrolls may not emit scroll events — keep the UI thread in sync.
    scrollX.set(current.index * interval);
  }, [current, interval, scrollX]);

  const handleMomentumEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (items.length === 0) return;
      const raw = Math.round(event.nativeEvent.contentOffset.x / interval);
      const index = Math.max(0, Math.min(items.length - 1, raw));
      const key = itemKey(items[index]);
      // Settling on the last loaded day (the placeholder peeks next to it) or
      // on the placeholder itself is the user reaching past what is loaded.
      if (index >= cards.length - 1) onNeedLaterDates?.();
      if (key !== current?.key) {
        scrollSettledRef.current = true;
        setCurrent({ key, index });
        // Swipe-away releases the previous card's hold and its checked rows.
        releaseHold();
        setWeekOpen(false);
      }
    },
    [cards.length, current, interval, items, onNeedLaterDates, releaseHold]
  );

  const handleToggle = useCallback(
    (task: MobileTask, completed: boolean) => {
      const id = String(task._id);
      if (completed) {
        onReopenTask?.(task._id);
        endSettle(id);
        dropHold(id);
      } else {
        onCompleteTask?.(task._id);
        // Stamp the local completion so the Done row shows its time before
        // the server's completed list arrives.
        setJustCompleted((prev) => ({ ...prev, [id]: { ...task, completedAt: Date.now() } }));
        const previous = settleTimers.current.get(id);
        if (previous !== undefined) clearTimeout(previous);
        setConfirmedIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        const previousHold = holdTimers.current.get(id);
        if (previousHold !== undefined) clearTimeout(previousHold);
        holdTimers.current.delete(id);
        settleTimers.current.set(
          id,
          setTimeout(() => {
            endSettle(id);
            holdTimers.current.set(id, setTimeout(() => dropHold(id), DONE_HOLD_MAX_MS));
          }, DONE_SETTLE_MS)
        );
        setSettlingIds((prev) => new Set(prev).add(id));
      }
    },
    [dropHold, endSettle, onCompleteTask, onReopenTask]
  );
  const canToggle = Boolean(onCompleteTask);

  // Jump straight to any card — the day strip's cell taps and its "back to
  // today" affordance both call this (the latter with landingIndex). Marks the
  // change as scroll-driven so the pin effect doesn't cut the glide short.
  const jumpToCard = useCallback(
    (index: number) => {
      if (index < 0 || index >= cards.length) return;
      listRef.current?.scrollToOffset({ offset: index * interval, animated: !reducedMotion });
      scrollSettledRef.current = true;
      setCurrent({ key: cardKey(cards[index]), index });
      // Navigating away releases the previous card's Day-clear hold.
      releaseHold();
      setWeekOpen(false);
    },
    [cards, interval, reducedMotion, releaseHold]
  );

  // With no card to swipe from, the empty near window is itself the edge of
  // what is loaded: there is no gesture left, so look further out.
  const isAxisEmpty = cards.length === 0;
  useEffect(() => {
    if (isAxisEmpty) onNeedLaterDates?.();
  }, [isAxisEmpty, onNeedLaterDates]);

  if (cards.length === 0) {
    return (
      <View style={styles.emptyContainer}>
        {isLaterDatesLoading ? <LaterDatesSkeleton layout="carousel" /> : emptyComponent}
      </View>
    );
  }

  // Week nav pieces for the viewed card only — trigger in the title slot,
  // expanded panel under the card header.
  const isViewedCard = (item: DayCarouselCard) => current?.key === cardKey(item);
  const weekNavProps = {
    cards,
    currentIndex: current?.index ?? null,
    today,
    scrollX,
    interval,
    reducedMotion,
  };
  const weekTriggerFor = (item: DayCarouselCard): ReactNode => {
    if (item.kind === "overdue" || !isViewedCard(item) || weekOpen) return null;
    const isRelativeDay = item.dateKey === today || item.dateKey === tomorrow;
    const label =
      !isRelativeDay ? "Jump to a day" : weekdayDate(item.dateKey);
    return (
      <DayStripTrigger
        label={label}
        open={false}
        onPress={() => setWeekOpen(true)}
      />
    );
  };
  const renderWeekPanel = (item: DayCarouselCard): ReactNode => {
    if (item.kind === "overdue" || !isViewedCard(item) || !weekOpen) return null;
    return (
      <DayStripWeek
        {...weekNavProps}
        onJumpToCard={jumpToCard}
        onCollapse={() => setWeekOpen(false)}
      />
    );
  };

  return (
    <View style={[styles.container, { paddingBottom: tabBarHeight + spacing.sm }]}>
      <Animated.FlatList<CarouselItem>
        ref={listRef}
        horizontal
        data={items}
        keyExtractor={itemKey}
        showsHorizontalScrollIndicator={false}
        snapToInterval={interval}
        decelerationRate="fast"
        disableIntervalMomentum
        getItemLayout={(_, index) => ({ length: interval, offset: index * interval, index })}
        initialScrollIndex={landingIndex}
        contentContainerStyle={styles.carouselContent}
        onScroll={scrollHandler}
        scrollEventThrottle={16}
        onMomentumScrollEnd={handleMomentumEnd}
        renderItem={({ item, index }) => (
          <CarouselCardShell
            index={index}
            interval={interval}
            cardWidth={cardWidth}
            scrollX={scrollX}
            reducedMotion={reducedMotion}
          >
            {item.kind === "later" ? (
              <View style={styles.card}>
                <LaterDatesSkeleton layout="carousel" />
              </View>
            ) : item.kind === "overdue" ? (
              <OverdueCard
                tasks={overdueTasks}
                today={today}
                getGoalName={getGoalName}
                onCompleteTask={onCompleteTask}
                onEditTask={onEditTask}
                 onTriage={onTriageOverdue}
                 onRescheduleAllGoals={onRescheduleAllGoals}
               />
            ) : (
              <DayCardView
                dateKey={item.dateKey}
                tasks={item.tasks}
                isCurrent={current?.key === item.dateKey}
                today={today}
                tomorrow={tomorrow}
                justCompleted={justCompleted}
                settlingIds={settlingIds}
                completedTasks={completedTasks}
                isRefreshing={isRefreshing}
                onRefresh={onRefresh}
                onToggle={handleToggle}
                toggleDisabled={!canToggle}
                onEditTask={onEditTask}
                getGoalName={getGoalName}
                weekTrigger={weekTriggerFor(item)}
                weekPanel={renderWeekPanel(item)}
              />
            )}
          </CarouselCardShell>
        )}
      />

    </View>
  );
}

// ─── Styles ─────────────────────────────────────────────────────────────────

const styles = createThemedStyles({
  container: {
    flex: 1,
  },
  emptyContainer: {
    flex: 1,
  },
  carouselContent: {
    paddingHorizontal: spacing.lg,
  },
  card: {
    flex: 1,
    backgroundColor: colors.bgCard,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
    ...shadow.sm,
  },
  cardToday: {
    borderColor: colors.accentSoft,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  overdueHeader: {
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  cardHeaderText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  cardLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  cardLabel: {
    color: colors.textPrimary,
    fontFamily: fonts.sansSemibold,
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.35,
  },
  cardLabelToday: {
    color: colors.accent,
  },
  cardSubtitle: {
    color: colors.textMuted,
    ...typography.bodyMd,
  },
  cardCount: {
    color: colors.textMuted,
    ...typography.bodyMd,
    paddingTop: 4,
  },
  progressBlock: {
    minWidth: 124,
    alignItems: "flex-end",
    gap: spacing.xs,
    paddingTop: 4,
  },
  progressPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.md,
    borderCurve: "continuous",
    backgroundColor: colors.successMuted,
  },
  progressPillText: {
    color: colors.success,
    fontFamily: fonts.sansSemibold,
    fontSize: 12,
    lineHeight: 16,
  },
  progressTrack: {
    width: 124,
    height: 6,
    borderRadius: 2,
    borderCurve: "continuous",
    backgroundColor: colors.borderSubtle,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 2,
    borderCurve: "continuous",
    backgroundColor: colors.accent,
  },
  cardListContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    paddingVertical: spacing.rowY,
  },
  taskCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.bgFloating,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  rowCheckboxHit: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  rowCheckbox: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bgSurface,
    borderWidth: 1.5,
    borderColor: colors.borderControl,
  },
  rowCheckboxCompleted: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  rowCheckboxPressed: {
    opacity: 0.68,
  },
  rowCheckboxDisabled: {
    opacity: 0.45,
  },
  rowCompact: {
    paddingVertical: spacing.sm,
  },
  rowPressed: {
    opacity: 0.7,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  titleLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary,
    ...typography.title,
  },
  rowTitleDone: {
    color: colors.textCompleted,
    textDecorationLine: "line-through",
  },
  rowDescription: {
    color: colors.textSecondary,
    ...typography.bodyMd,
  },
  rowMeta: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  goalPill: {
    maxWidth: 140,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radii.md,
    borderCurve: "continuous",
  },
  goalPillText: {
    fontFamily: fonts.sansSemibold,
    fontSize: 12,
    lineHeight: 16,
  },
  metaGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minWidth: 0,
    flexShrink: 0,
  },
  metaText: {
    color: colors.textMuted,
    fontFamily: fonts.sans,
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  metaDivider: {
    width: StyleSheet.hairlineWidth,
    height: 14,
    backgroundColor: colors.border,
  },
  priorityPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.md,
    borderCurve: "continuous",
    flexShrink: 0,
  },
  priorityPillText: {
    fontFamily: fonts.sansSemibold,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.2,
  },
  rowChevron: {
    minWidth: 24,
    minHeight: 44,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  dayClearWrap: {
    alignItems: "center",
    gap: spacing.sm,
    paddingTop: spacing.section,
    paddingBottom: spacing.lg,
  },
  dayClearBadge: {
    width: 44,
    height: 44,
    borderRadius: radii.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.successMuted,
  },
  dayClearTitle: {
    color: colors.textSecondary,
    fontFamily: fonts.sansSemibold,
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.1,
  },
  overdueCard: {
    backgroundColor: colors.bgSurface,
  },
  overdueLabel: {
    flexShrink: 0,
    color: colors.textPrimary,
    ...typography.headline,
    fontSize: 21,
    lineHeight: 27,
  },
  overdueTaskTitle: {
    fontSize: 15,
    lineHeight: 21,
  },
  overdueTitleRow: {
    alignSelf: "stretch",
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  overdueCountPill: {
    flexShrink: 0,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.md,
    borderCurve: "continuous",
    backgroundColor: colors.errorMuted,
  },
  overdueCountPillText: {
    color: colors.error,
    fontFamily: fonts.sansSemibold,
    fontSize: 11,
    lineHeight: 15,
  },
  overdueFooter: {
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
  },
  overdueFooterAction: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
  },
  overdueFooterText: { color: colors.accent, ...typography.micro },
  overdueList: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.lg,
  },
  overdueIconTile: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: colors.errorMuted,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  overdueIconTileDone: {
    backgroundColor: colors.successMuted,
  },
  overdueTask: {
    marginBottom: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    gap: 6,
    backgroundColor: colors.bgFloating,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.md,
    overflow: "hidden",
  },
  overdueTaskCompleted: {
    backgroundColor: colors.successMuted,
    borderColor: colors.success,
  },
  overdueTaskTop: { flexDirection: "row", alignItems: "flex-start", gap: spacing.xs },
  overdueTaskMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  overdueTaskText: { flex: 1, minWidth: 0, gap: 3 },
  overdueMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    minWidth: 0,
  },
  overdueMetaText: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10,
    lineHeight: 13,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    flexShrink: 1,
  },
  overdueNoGoalPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderCurve: "continuous",
    backgroundColor: colors.bgSurface,
    flexShrink: 1,
  },
  overdueNoGoalPillText: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 9,
    lineHeight: 13,
    letterSpacing: 0.6,
  },
  overdueGoalPill: {
    maxWidth: 132,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.md,
    borderCurve: "continuous",
    flexShrink: 1,
  },
  overdueGoalPillText: {
    fontFamily: fonts.sansSemibold,
    fontSize: 10,
    lineHeight: 13,
  },
  overdueAgePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.md,
    borderCurve: "continuous",
    backgroundColor: colors.deadlineMuted,
    flexShrink: 0,
  },
  overdueAgePillText: {
    color: colors.deadline,
    fontFamily: fonts.sansSemibold,
    fontSize: 10,
    lineHeight: 13,
  },
  compactCompleteHit: { minHeight: 44, justifyContent: "center" },
  compactCompleteVisual: {
    height: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.success,
    borderRadius: radii.md,
  },
  compactCompleteText: {
    color: colors.success,
    fontFamily: fonts.mono,
    fontSize: 10,
    lineHeight: 13,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  overdueRescheduleAction: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 4,
    flexShrink: 0,
  },
  overdueRescheduleText: {
    color: colors.textSecondary,
    fontFamily: fonts.sansSemibold,
    fontSize: 10,
    lineHeight: 13,
  },
  compactOptions: {
    flexDirection: "row",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.bgSurface,
  },
  compactOptionHit: {
    flex: 1,
    minHeight: 64,
    justifyContent: "center",
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.borderSubtle,
  },
  compactOptionToday: {
    backgroundColor: colors.accentDim,
  },
  compactOptionTomorrow: {
    backgroundColor: colors.warningMuted,
  },
  compactOptionWeekend: {
    backgroundColor: colors.bgSurface,
  },
  compactOptionPickDate: {
    backgroundColor: colors.bgCard,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.accentSoft,
  },
  compactOptionVisual: { minHeight: 52, alignItems: "center", justifyContent: "center", gap: spacing.xs, paddingHorizontal: spacing.xs },
  compactOptionText: { color: colors.textSecondary, ...typography.bodyMd, fontSize: 11, lineHeight: 15, textAlign: "center" },
});
