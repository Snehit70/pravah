/**
 * Progress screen.
 *
 * A reflective (not gamified) analytics page: a recent-momentum hero, an
 * all-time consistency journey, work-rhythm mini-charts, and goals in motion —
 * then a searchable completion-history modal. The filename stays `Insights`
 * for wiring compatibility; user-facing language is "Progress".
 *
 * Everything is derived on-device from the task list (already in memory) plus
 * the local goals stores. Charts render with react-native-svg + reanimated
 * only, so the whole screen stays OTA-updatable.
 */

import { useEffect, useMemo, useState, type JSX, type ReactNode } from "react";
import {
  AppState,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { ScrollViewWithScrollbar } from "../components/ScrollViewWithScrollbar";
import { FlatListWithScrollbar } from "../components/FlatListWithScrollbar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileTask } from "../components/TaskCard";
import { HeroVelocityChart } from "../components/HeroVelocityChart";
import { ConsistencyHeatmap } from "../components/ConsistencyHeatmap";
import { RhythmMiniCharts } from "../components/RhythmMiniCharts";
import { GoalsProgress } from "../components/GoalsProgress";
import { SlidingSegmented, type SegmentedItem } from "../components/SlidingSegmented";
import { InlineSegmented, type InlineSegmentedItem } from "../components/InlineSegmented";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  LedgerCheckIcon,
} from "../components/UiIcons";
import { SearchField } from "../components/SearchField";
import { ProgressPageSkeleton } from "../components/LoadingSkeleton";
import CompletionHistoryIcon from "../assets/icons/completion-history.svg";
import ProgressPathArt from "../assets/icons/empty-progress-path.svg";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { useGoalLinks, useGoals } from "../hooks/useGoals";
import {
  completionsByDay,
  completionsByHour,
  completionsByWeekday,
  currentStreak,
  longestStreak,
  medianCycleTimeDays,
  rollingAverage,
} from "../lib/statsAggregators";
import { computeGoalProgress, goalsInMotion } from "../lib/goalProgress";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";

type HistoryWindow = "today" | "yesterday" | "7d" | "30d" | "all";
type RangeKey = "7d" | "30d" | "90d";

type InsightsScreenProps = {
  tasks: MobileTask[];
  completedTasks: MobileTask[];
  isLoading: boolean;
  isRefreshing: boolean;
  tabBarHeight: number;
  onRefresh: () => Promise<void>;
  renderCompletedTaskItem: ({ item }: { item: MobileTask }) => JSX.Element;
  /** Opens one goal on the Goals tab. */
  onOpenGoal?: (goalId: string) => void;
  /** Opens the Goals tab. */
  onOpenGoals?: () => void;
};

const RANGE_DAYS: Record<RangeKey, number> = { "7d": 7, "30d": 30, "90d": 90 };
const RANGE_OPTIONS: Array<InlineSegmentedItem<RangeKey>> = [
  { value: "7d", label: "7D", accessibilityLabel: "Show last 7 days" },
  { value: "30d", label: "30D", accessibilityLabel: "Show last 30 days" },
  { value: "90d", label: "90D", accessibilityLabel: "Show last 90 days" },
];
// The window is a rolling N days ending today, not a calendar period — the
// hero's own axis reads "16 Jun → 15 Jul" while the old copy said "this month".
// Say what the data actually is.
const RANGE_PERIOD: Record<RangeKey, string> = {
  "7d": "last 7 days",
  "30d": "last 30 days",
  "90d": "last 90 days",
};
const RANGE_COMPARISON: Record<RangeKey, string> = {
  "7d": "vs previous 7 days",
  "30d": "vs previous 30 days",
  "90d": "vs previous 90 days",
};
const GOALS_SHOWN = 6;

const HISTORY_WINDOWS: Array<SegmentedItem<HistoryWindow>> = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "all", label: "All" },
];

function completionTime(task: MobileTask): number {
  return task.completedAt ?? task.updatedAt;
}

function localDateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

export function InsightsScreen({
  tasks,
  completedTasks,
  isLoading,
  isRefreshing,
  tabBarHeight,
  onRefresh,
  renderCompletedTaskItem,
  onOpenGoal,
  onOpenGoals,
}: InsightsScreenProps) {
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const [historyVisible, setHistoryVisible] = useState(false);
  const [query, setQuery] = useState("");
  // Opens on everything, so the list matches the count on the entry row.
  const [window, setWindow] = useState<HistoryWindow>("all");
  const [range, setRange] = useState<RangeKey>("30d");
  // First mount draws Momentum alone; Rhythm and Journey follow a frame later,
  // so opening the tab paints and answers taps before the heavier charts land.
  const [chartsReady, setChartsReady] = useState(false);
  useEffect(() => {
    if (chartsReady) return;
    const frame = requestAnimationFrame(() => setChartsReady(true));
    return () => cancelAnimationFrame(frame);
  }, [chartsReady]);
  // The anchor every aggregation window hangs off. Re-anchored on foreground
  // and pull-to-refresh so a screen kept mounted across midnight doesn't keep
  // reporting ranges that end on yesterday.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setNow(Date.now());
    });
    return () => subscription.remove();
  }, []);

  const { goals } = useGoals();
  const links = useGoalLinks();

  const windowDays = RANGE_DAYS[range];

  // ── Recent momentum (hero) ────────────────────────────────────────────
  const series = useMemo(
    () => completionsByDay(tasks, now, windowDays),
    [tasks, now, windowDays],
  );
  const rangeTotal = useMemo(() => series.reduce((s, p) => s + p.count, 0), [series]);
  // Daily completion data is spiky (bursts between zero-days); a light rolling
  // average turns it into a calm momentum curve. The headline stays the raw
  // sum — only the line's shape is smoothed.
  const heroSeries = useMemo(() => {
    // Odd, centered windows (radius 1/2/3): calmer at wider ranges without the
    // lag a trailing average would add. The kernel is triangular, so a wider
    // range buys smoothness without the shelves a boxcar leaves behind.
    const w = range === "7d" ? 3 : range === "30d" ? 5 : 7;
    const avg = rollingAverage(series, w);
    return series.map((p, i) => ({ date: p.date, count: avg[i] }));
  }, [series, range]);
  const delta = useMemo(() => {
    // This window vs. the immediately preceding window of the same length.
    const previousPeriodEnd = new Date(now);
    previousPeriodEnd.setDate(previousPeriodEnd.getDate() - windowDays);
    const prev = completionsByDay(tasks, previousPeriodEnd.getTime(), windowDays);
    const lastPeriod = prev.reduce((s, p) => s + p.count, 0);
    const deltaPct = lastPeriod === 0 ? null : ((rangeTotal - lastPeriod) / lastPeriod) * 100;
    return { thisPeriod: rangeTotal, lastPeriod, deltaPct };
  }, [tasks, now, windowDays, rangeTotal]);

  // ── All-time journey (heatmap) ────────────────────────────────────────
  const journeyDays = useMemo(() => {
    const earliestCompletion = tasks.reduce<number | null>((earliest, task) => {
      if (task.completedAt === undefined || task.completedAt > now) return earliest;
      return earliest === null ? task.completedAt : Math.min(earliest, task.completedAt);
    }, null);
    if (earliestCompletion === null) return 1;
    const first = new Date(earliestCompletion);
    const today = new Date(now);
    const firstDay = Date.UTC(first.getFullYear(), first.getMonth(), first.getDate());
    const todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    return Math.floor((todayDay - firstDay) / 86_400_000) + 1;
  }, [tasks, now]);
  const journeySeries = useMemo(
    () => completionsByDay(tasks, now, journeyDays),
    [tasks, now, journeyDays],
  );
  const streak = useMemo(() => currentStreak(tasks, now), [tasks, now]);
  const best = useMemo(() => longestStreak(tasks), [tasks]);

  // ── Rhythm ────────────────────────────────────────────────────────────
  const weekday = useMemo(
    () => completionsByWeekday(tasks, now, windowDays),
    [tasks, now, windowDays],
  );
  const hour = useMemo(
    () => completionsByHour(tasks, now, windowDays),
    [tasks, now, windowDays],
  );
  const cycle = useMemo(
    () => medianCycleTimeDays(tasks, now, windowDays),
    [tasks, now, windowDays],
  );

  // ── Goals in motion ───────────────────────────────────────────────────
  const goalRows = useMemo(
    () => goalsInMotion(computeGoalProgress(goals, links, tasks)),
    [goals, links, tasks],
  );
  const todayKey = useMemo(() => localDateKey(now), [now]);
  const overdueGoals = useMemo(
    () => goalRows.filter((row) => row.goal.deadline && row.goal.deadline < todayKey).length,
    [goalRows, todayKey],
  );

  // ── History modal ─────────────────────────────────────────────────────
  // Sorting and filtering hundreds of tasks is only worth doing while the
  // history sheet is open; the entry row needs just the count.
  const orderedCompleted = useMemo(
    () =>
      historyVisible
        ? [...completedTasks].sort((a, b) => completionTime(b) - completionTime(a))
        : [],
    [completedTasks, historyVisible],
  );
  const historyTasks = useMemo(() => {
    if (!historyVisible) return [];
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    let start: number | null = null;
    let end: number | null = null;
    if (window === "today") {
      start = startOfToday.getTime();
    } else if (window === "yesterday") {
      end = startOfToday.getTime();
      startOfToday.setDate(startOfToday.getDate() - 1);
      start = startOfToday.getTime();
    } else if (window === "7d") {
      start = now - 7 * 86_400_000;
    } else if (window === "30d") {
      start = now - 30 * 86_400_000;
    }
    return orderedCompleted.filter((task) => {
      const completedAt = completionTime(task);
      if (start !== null && completedAt < start) return false;
      if (end !== null && completedAt >= end) return false;
      if (!normalizedQuery) return true;
      return `${task.title} ${task.description ?? ""}`
        .toLocaleLowerCase()
        .includes(normalizedQuery);
    });
  }, [historyVisible, now, orderedCompleted, query, window]);
  const closeHistory = () => {
    setHistoryVisible(false);
    setQuery("");
    setWindow("all");
  };

  const showInitialSkeleton = isLoading;
  // Every chart here plots completions, so before the first one there is
  // nothing to draw: one empty state replaces Momentum, Rhythm and Journey.
  const neverCompleted = journeySeries.every((point) => point.count === 0);

  return (
    <View style={styles.root}>
      <ScrollViewWithScrollbar
        indicatorBottomInset={tabBarHeight}
        style={styles.root}
        contentContainerStyle={{
          paddingTop: spacing.md,
          paddingBottom: tabBarHeight + spacing.lg,
          // tokens.ts documents `section` as the gap between major sections, and
          // these are the major sections; `lg` packed them at half that density.
          gap: spacing.section,
        }}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              setNow(Date.now());
              void onRefresh();
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.bgCard}
          />
        }
      >
        {showInitialSkeleton ? (
          <ProgressPageSkeleton />
        ) : (
          <>
        {neverCompleted ? (
          <View style={styles.emptyState}>
            <ProgressPathArt
              width={200}
              height={88}
              color={colors.textPrimary}
              style={styles.emptyArt}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            />
            <Text style={styles.emptyTitle}>No progress yet.</Text>
            <Text style={styles.emptyText}>Finish a task and your progress starts here.</Text>
          </View>
        ) : (
          <>
        <View>
          <SectionHeader
            label="Recent momentum"
            right={
              <InlineSegmented
                options={RANGE_OPTIONS}
                value={range}
                onSelect={setRange}
              />
            }
          />
          <HeroVelocityChart
            series={heroSeries}
            rawCounts={series.map((p) => p.count)}
            total={rangeTotal}
            periodLabel={RANGE_PERIOD[range]}
            comparisonLabel={RANGE_COMPARISON[range]}
            delta={delta}
          />
          {completedTasks.length > 0 ? (
            <Pressable
              onPress={() => setHistoryVisible(true)}
              accessibilityRole="button"
              accessibilityLabel={`View completion history, ${completedTasks.length} tasks`}
              style={({ pressed }) => [styles.historyButton, pressed && { opacity: 0.72 }]}
            >
              <CompletionHistoryIcon width={20} height={20} color={colors.textSecondary} />
              <Text style={styles.historyButtonText}>Completion history</Text>
              <View style={styles.historyButtonMeta}>
                <Text style={styles.historyButtonCount}>{completedTasks.length}</Text>
                <ChevronRightIcon color={colors.textDim} size={16} />
              </View>
            </Pressable>
          ) : null}
        </View>

        {chartsReady ? (
          <>
        <View>
          {/* Rhythm follows the range control above, so it says which one. */}
          <SectionHeader label="Rhythm" caption={`When you finish tasks, ${RANGE_PERIOD[range]}`} />
          <RhythmMiniCharts weekday={weekday} hour={hour} cycleDays={cycle} />
        </View>

        <View>
          <SectionHeader label="Journey" caption="Every day you showed up" />
          <ConsistencyHeatmap
            series={journeySeries}
            currentStreak={streak}
            bestStreak={best}
          />
        </View>
          </>
        ) : null}
          </>
        )}

        {goalRows.length > 0 ? (
          <View>
            <SectionHeader
              label="Goals in motion"
              caption={`${goalRows.length} ${goalRows.length === 1 ? "goal" : "goals"} open${
                overdueGoals > 0 ? ` · ${overdueGoals} overdue` : ""
              }`}
            />
            <GoalsProgress
              rows={goalRows.slice(0, GOALS_SHOWN)}
              todayKey={todayKey}
              moreCount={Math.max(0, goalRows.length - GOALS_SHOWN)}
              onOpenGoal={onOpenGoal}
              onOpenGoals={onOpenGoals}
            />
          </View>
        ) : null}

          </>
        )}
      </ScrollViewWithScrollbar>

      <Modal
        visible={historyVisible}
        animationType={reducedMotion ? "none" : "slide"}
        presentationStyle="fullScreen"
        statusBarTranslucent
        onRequestClose={closeHistory}
      >
        <View style={styles.historyRoot}>
          <View style={[styles.historyHeader, { paddingTop: insets.top + spacing.sm }]}>
            <Pressable
              onPress={closeHistory}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Back"
              style={({ pressed }) => [styles.closeAction, pressed && { opacity: 0.65 }]}
            >
              <ChevronLeftIcon color={colors.textPrimary} size={20} />
            </Pressable>
            <View style={styles.historyTitleBlock}>
              <View style={styles.historyTitleRow}>
                <CompletionHistoryIcon
                  width={22}
                  height={22}
                  color={colors.textSecondary}
                />
                <Text accessibilityRole="header" style={styles.historyTitle}>Completion history</Text>
              </View>
              <Text style={styles.historyCount}>
                {historyTasks.length} {historyTasks.length === 1 ? "task" : "tasks"}
              </Text>
            </View>
            <View style={styles.headerSpacer} />
          </View>

          <View style={styles.historyTools}>
            <SearchField
              compact
              value={query}
              onChangeText={setQuery}
              placeholder="Search completed tasks"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="Search completed tasks"
            />
            <SlidingSegmented
              options={HISTORY_WINDOWS}
              value={window}
              onSelect={setWindow}
            />
          </View>

          <FlatListWithScrollbar
            data={historyTasks}
            keyExtractor={(item) => String(item._id)}
            renderItem={renderCompletedTaskItem}
            contentContainerStyle={{
              paddingTop: spacing.sm,
              paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.lg,
            }}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <View style={styles.emptyState}>
                <View style={styles.emptyIconWrap}>
                  <LedgerCheckIcon color={colors.textSecondary} size={28} />
                </View>
                <Text style={styles.emptyTitle}>No matching completed tasks.</Text>
                <Text style={styles.emptyText}>Change the search or time window.</Text>
              </View>
            }
          />
        </View>
      </Modal>
    </View>
  );
}

/**
 * Section header: an uppercase eyebrow with its caption stacked beneath it.
 *
 * The caption used to sit right-aligned on the same line under
 * `numberOfLines={1}`, which truncated the warmest writing on the screen
 * ("Every day you sho…") on narrow devices. Stacked, it has the full width.
 * `right` takes a node for headers that carry a control instead of prose.
 */
function SectionHeader({
  label,
  caption,
  right,
}: {
  label: string;
  caption?: string;
  right?: ReactNode;
}) {
  return (
    <View style={styles.sectionHeader}>
      <View style={styles.sectionHeaderRow}>
        <Text style={styles.sectionEyebrow}>{label}</Text>
        {right}
      </View>
      {caption ? <Text style={styles.sectionCaption}>{caption}</Text> : null}
    </View>
  );
}

const styles = createThemedStyles({
  root: {
    flex: 1,
  },
  sectionHeader: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    gap: 2,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    minHeight: 32,
  },
  sectionEyebrow: {
    ...typography.micro,
    color: colors.textSecondary,
  },
  sectionCaption: {
    ...typography.bodyMd,
    color: colors.textMuted,
  },
  historyButton: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    minHeight: 52,
    paddingHorizontal: spacing.lg,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    borderRadius: radii.xl,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgCard,
  },
  historyButtonText: {
    ...typography.title,
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary,
  },
  historyButtonMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flexShrink: 0,
  },
  historyButtonCount: {
    ...typography.numeric,
    color: colors.textSecondary,
  },
  historyRoot: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  historyHeader: {
    minHeight: 64,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  closeAction: {
    width: 40,
    height: 40,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  historyTitleBlock: {
    flex: 1,
    alignItems: "center",
  },
  historyTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  historyTitle: {
    ...typography.headline,
    color: colors.textPrimary,
  },
  historyCount: {
    ...typography.micro,
    color: colors.textMuted,
  },
  headerSpacer: {
    width: 40,
    height: 40,
  },
  historyTools: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  emptyState: {
    paddingHorizontal: spacing.xxl,
    paddingVertical: spacing.section,
    alignItems: "center",
    gap: spacing.sm,
  },
  emptyIconWrap: {
    width: 56,
    height: 56,
    borderRadius: radii.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    marginBottom: spacing.xs,
  },
  emptyArt: {
    marginBottom: spacing.md,
  },
  emptyTitle: {
    ...typography.headline,
    color: colors.textPrimary,
    textAlign: "center",
  },
  emptyText: {
    ...typography.bodyMd,
    color: colors.textSecondary,
    textAlign: "center",
  },
});
