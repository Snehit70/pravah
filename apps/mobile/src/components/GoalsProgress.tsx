/**
 * GoalsProgress
 *
 * "Goals in motion": each goal with linked tasks still in flight, shown as a
 * bar that fills to its done/total ratio on entry. Deadline-urgent goals get a
 * subtle marker. Reflective, not a scoreboard — the bar is information about
 * how close you are, not a target to grind.
 *
 * Each row opens its goal, and the "+N more" footer opens the Goals tab, so an
 * overdue goal is one tap from the tasks that would move it.
 *
 * Progress ratios come from lib/goalProgress (shared with GoalsScreen), so the
 * two surfaces never disagree.
 */

import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { GoalProgressRow } from "../lib/goalProgress";
import { ChevronRightIcon } from "./UiIcons";
import { colors, motion, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";

type Props = {
  rows: GoalProgressRow[];
  /** Local-date YYYY-MM-DD for "today", for deadline urgency. */
  todayKey: string;
  /** Goals in motion beyond the ones shown, summarised as a footer. */
  moreCount?: number;
  /** Opens one goal. Absent, rows are read-only. */
  onOpenGoal?: (goalId: string) => void;
  /** Opens the Goals tab from the "+N more" footer. */
  onOpenGoals?: () => void;
};

type Urgency = "overdue" | "soon" | null;

function urgencyFor(deadline: string | undefined, todayKey: string): Urgency {
  if (!deadline) return null;
  if (deadline < todayKey) return "overdue";
  const days = dayDiff(todayKey, deadline);
  return days <= 5 ? "soon" : null;
}

function dayDiff(fromKey: string, toKey: string): number {
  const [fy, fm, fd] = fromKey.split("-").map(Number);
  const [ty, tm, td] = toKey.split("-").map(Number);
  const a = new Date(fy, fm - 1, fd).getTime();
  const b = new Date(ty, tm - 1, td).getTime();
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

export function GoalsProgress({
  rows,
  todayKey,
  moreCount = 0,
  onOpenGoal,
  onOpenGoals,
}: Props) {
  if (rows.length === 0) return null;
  return (
    <View style={styles.list}>
      {rows.map((row) => (
        <GoalRow
          key={row.goal.id}
          row={row}
          urgency={urgencyFor(row.goal.deadline, todayKey)}
          onPress={onOpenGoal ? () => onOpenGoal(row.goal.id) : undefined}
        />
      ))}
      {moreCount > 0 ? (
        <Pressable
          onPress={onOpenGoals}
          disabled={!onOpenGoals}
          accessibilityRole="button"
          accessibilityLabel={`${moreCount} more ${moreCount === 1 ? "goal" : "goals"}. Open Goals.`}
          style={({ pressed }) => [styles.moreRow, pressed && styles.pressed]}
        >
          <Text style={styles.moreText}>
            {moreCount} more in Goals
          </Text>
          {onOpenGoals ? (
            <ChevronRightIcon color={colors.textMuted} size={15} strokeWidth={1.8} />
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

function GoalRow({
  row,
  urgency,
  onPress,
}: {
  row: GoalProgressRow;
  urgency: Urgency;
  onPress?: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const fill = useSharedValue(reducedMotion ? row.ratio : 0);
  useEffect(() => {
    if (reducedMotion) {
      fill.value = row.ratio;
      return;
    }
    // Animate from wherever the bar is, so a refresh slides it to the new
    // ratio instead of emptying and refilling it.
    fill.value = withTiming(row.ratio, {
      duration: motion.duration.deliberate,
      easing: Easing.out(Easing.cubic),
    });
  }, [row.ratio, reducedMotion, fill]);

  const fillStyle = useAnimatedStyle(() => ({ width: `${Math.round(fill.value * 100)}%` }));

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [styles.row, pressed && onPress && styles.pressed]}
      accessible
      accessibilityRole={onPress ? "button" : "progressbar"}
      accessibilityValue={{ now: row.done, min: 0, max: row.total }}
      accessibilityLabel={`${row.goal.text}, ${row.done} of ${row.total} tasks done${
        urgency === "overdue" ? ", overdue" : urgency === "soon" ? ", due soon" : ""
      }`}
      accessibilityHint={onPress ? "Opens the goal." : undefined}
    >
      <View style={styles.rowHeader}>
        <Text style={styles.goalTitle} numberOfLines={1}>
          {row.goal.text}
        </Text>
        <View style={styles.rowMeta}>
          {urgency ? (
            <Text style={[styles.urgency, urgency === "overdue" && styles.urgencyOverdue]}>
              {urgency === "overdue" ? "Overdue" : "Due soon"}
            </Text>
          ) : null}
          <Text style={styles.count}>
            {row.done}/{row.total}
          </Text>
          {onPress ? (
            <ChevronRightIcon color={colors.textMuted} size={15} strokeWidth={1.8} />
          ) : null}
        </View>
      </View>
      <View style={styles.track} importantForAccessibility="no-hide-descendants">
        <Animated.View
          // Static fallback width: the Progress section's entering animation
          // can drop an animated value written while it runs.
          style={[styles.fill, { width: `${row.ratio * 100}%` }, fillStyle]}
        />
      </View>
    </Pressable>
  );
}

const styles = createThemedStyles({
  list: {
    marginHorizontal: spacing.lg,
    padding: spacing.md,
    borderRadius: radii.xl,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgCard,
    gap: spacing.md,
  },
  row: {
    gap: spacing.xs,
  },
  pressed: {
    opacity: 0.68,
  },
  rowHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  goalTitle: {
    ...typography.bodyLg,
    color: colors.textPrimary,
    flex: 1,
    fontFamily: typography.title.fontFamily,
  },
  rowMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  urgency: {
    ...typography.micro,
    color: colors.warning,
  },
  urgencyOverdue: {
    color: colors.error,
  },
  count: {
    ...typography.numeric,
    color: colors.textSecondary,
  },
  track: {
    height: 8,
    borderRadius: radii.full,
    backgroundColor: colors.bgInput,
    overflow: "hidden",
  },
  fill: {
    height: "100%",
    borderRadius: radii.full,
    backgroundColor: colors.accent,
  },
  moreRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    minHeight: 36,
  },
  moreText: {
    ...typography.bodyMd,
    color: colors.textSecondary,
  },
});
