/**
 * TimelineDoneSection — the "Done · N" fold at the bottom of Today on the Timeline.
 *
 * Completed tasks collect here so open work keeps the top of the day. Given
 * `renderTask`, each done task renders as the caller's own task card (the
 * carousel passes its open-row card, checked), so the fold reads as the same
 * cards further down. Without it, rows fall back to a quiet grouped list.
 * The fold starts expanded for a few rows and collapsed past that; the user's
 * own toggle wins after that. Tapping the check reopens the task, which sends
 * it back to the open list; tapping the row opens the editor.
 */

import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import type { MobileTask } from "./TaskCard";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "./UiIcons";
import { colors, fonts, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";
import { DONE_SECTION_EXPANDED_MAX, formatDoneTime } from "../lib/timelineDone";
import { useReducedMotion } from "../hooks/useReducedMotion";

type TimelineDoneSectionProps = {
  tasks: MobileTask[];
  getGoalName?: (taskId: string) => string | undefined;
  /** Reopen a done task. Absent while workspace actions are unavailable. */
  onReopen?: (task: MobileTask) => void;
  onPress?: (task: MobileTask) => void;
  /** "card" sits inside a carousel day card; "list" spans the list layout. */
  variant?: "card" | "list";
  /** Render each done task as this card instead of the built-in row. */
  renderTask?: (task: MobileTask) => ReactNode;
};

export function TimelineDoneSection({
  tasks,
  getGoalName,
  onReopen,
  onPress,
  variant = "card",
  renderTask,
}: TimelineDoneSectionProps) {
  const reducedMotion = useReducedMotion();
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  if (tasks.length === 0) return null;
  const expanded = expandedOverride ?? tasks.length <= DONE_SECTION_EXPANDED_MAX;
  const Chevron = expanded ? ChevronUpIcon : ChevronDownIcon;

  return (
    <View style={[styles.section, variant === "list" && styles.sectionList]}>
      <Pressable
        onPress={() => setExpandedOverride(!expanded)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${expanded ? "Hide" : "Show"} ${tasks.length} done ${tasks.length === 1 ? "task" : "tasks"}`}
        style={({ pressed }) => [styles.header, pressed && styles.pressed]}
      >
        <Text style={styles.headerText}>Done · {tasks.length}</Text>
        <Chevron color={colors.textMuted} size={18} strokeWidth={1.8} />
      </Pressable>

      {expanded && renderTask ? (
        <View>
          {tasks.map((task) => (
            <Animated.View
              key={String(task._id)}
              entering={reducedMotion ? undefined : FadeIn.duration(220)}
            >
              {renderTask(task)}
            </Animated.View>
          ))}
        </View>
      ) : null}

      {expanded && !renderTask ? (
        <View style={styles.list}>
          {tasks.map((task, index) => {
            const goalName = getGoalName?.(String(task._id));
            const doneAt = formatDoneTime(task.completedAt);
            const meta = [doneAt, goalName].filter(Boolean).join(" · ");
            return (
              <Animated.View
                key={String(task._id)}
                entering={reducedMotion ? undefined : FadeIn.duration(220)}
                style={[styles.row, index > 0 && styles.rowDivided]}
              >
                {/* Sibling pressables, not nested: each is its own focus stop. */}
                <Pressable
                  onPress={() => onReopen?.(task)}
                  disabled={!onReopen}
                  hitSlop={6}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: true, disabled: !onReopen }}
                  accessibilityLabel={`Mark ${task.title} incomplete`}
                  style={({ pressed }) => [styles.checkHit, pressed && styles.pressed]}
                >
                  <View style={[styles.check, !onReopen && styles.checkDisabled]}>
                    <CheckIcon size={14} color={colors.success} strokeWidth={2.2} />
                  </View>
                </Pressable>
                <Pressable
                  onPress={onPress ? () => onPress(task) : undefined}
                  disabled={!onPress}
                  accessibilityRole="button"
                  accessibilityLabel={`${task.title}, done${doneAt ? ` at ${doneAt}` : ""}${goalName ? `, ${goalName}` : ""}`}
                  accessibilityHint={onPress ? "Double tap to edit." : undefined}
                  style={({ pressed }) => [styles.body, pressed && onPress && styles.pressed]}
                >
                  <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
                    {task.title}
                  </Text>
                  {meta ? (
                    <Text style={styles.meta} numberOfLines={1} ellipsizeMode="tail">
                      {meta}
                    </Text>
                  ) : null}
                </Pressable>
              </Animated.View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = createThemedStyles({
  section: {
    marginTop: spacing.md,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
  },
  sectionList: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: spacing.xs,
  },
  headerText: {
    color: colors.textSecondary,
    fontFamily: fonts.sansSemibold,
    fontSize: 14,
    lineHeight: 20,
  },
  pressed: {
    opacity: 0.68,
  },
  list: {
    marginTop: spacing.xs,
    borderRadius: radii.md,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgSurface,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    paddingLeft: spacing.md,
  },
  rowDivided: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
  },
  body: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    justifyContent: "center",
    gap: 2,
    paddingVertical: spacing.sm,
    paddingRight: spacing.md,
  },
  checkHit: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  check: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.successMuted,
  },
  checkDisabled: {
    opacity: 0.45,
  },
  title: {
    color: colors.textCompleted,
    fontFamily: fonts.sans,
    fontSize: 15,
    lineHeight: 20,
  },
  meta: {
    color: colors.textMuted,
    ...typography.bodyMd,
    fontVariant: ["tabular-nums"],
  },
});
