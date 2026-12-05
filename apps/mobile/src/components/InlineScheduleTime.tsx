import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { getLocalDateString } from "../lib/dates";
import { haptic } from "../lib/haptic";
import {
  getTimeShortcuts,
  MINUTES_PER_DAY,
  readTimeDraft,
  snapTimeStrip,
  timeDraftFromMinutes,
  timeOfDay,
  TIME_STRIP_STEP,
  toScheduleTime,
  type ScheduleTimeDraft,
} from "../lib/schedule-time";
import { formatTime12h } from "../lib/task-form";
import { createThemedStyles } from "../theme/themeRuntime";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { ClockIcon } from "./UiIcons";

const TICKS = [
  { left: "0%", label: "12 AM" },
  { left: "25%", label: "6 AM" },
  { left: "50%", label: "Noon" },
  { left: "75%", label: "6 PM" },
] as const;
const PERIODS = ["AM", "PM"] as const;

export function InlineScheduleTime({
  deadline,
  draft,
  keyboardVisible,
  onChange,
}: {
  deadline: string;
  draft: ScheduleTimeDraft;
  keyboardVisible: boolean;
  onChange: (draft: ScheduleTimeDraft) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const minuteInput = useRef<TextInput>(null);
  const railWidth = useRef(0);
  const value = readTimeDraft(draft);
  const minuteOfDay = value ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : null;
  const nowPosition = `${timeOfDay(now) / MINUTES_PER_DAY * 100}%` as const;
  const isToday = getLocalDateString(now) === deadline;
  const shortcuts = getTimeShortcuts(deadline, now);

  const selectByPosition = useCallback((position: number) => {
    if (railWidth.current <= 0) return;
    onChange(timeDraftFromMinutes(snapTimeStrip(position, railWidth.current)));
  }, [onChange]);

  const gesture = useMemo(() => Gesture.Race(
    Gesture.Pan()
      .runOnJS(true)
      .activeOffsetX([-8, 8])
      .failOffsetY([-10, 10])
      .onStart((event) => selectByPosition(event.x))
      .onUpdate((event) => selectByPosition(event.x)),
    Gesture.Tap()
      .runOnJS(true)
      .onEnd((event, success) => { if (success) selectByPosition(event.x); }),
  ), [selectByPosition]);

  return (
    <View style={styles.panel}>
      <View style={styles.headingRow}>
        <View style={styles.heading}>
          <ClockIcon color={colors.textSecondary} size={19} />
          <Text style={styles.headingText}>Time</Text>
        </View>
        {!keyboardVisible && (draft.hour || draft.minute) ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => onChange({ ...draft, hour: "", minute: "" })}
            style={styles.remove}
          >
            <Text style={styles.removeText}>Remove time</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.fields}>
        <TextInput
          accessibilityLabel="Hour"
          keyboardType="number-pad"
          returnKeyType="next"
          submitBehavior="submit"
          onSubmitEditing={() => minuteInput.current?.focus()}
          selectTextOnFocus
          maxLength={2}
          value={draft.hour}
          placeholder="–"
          placeholderTextColor={colors.textMuted}
          onChangeText={(hour) => onChange({ ...draft, hour: hour.replace(/\D/g, "") })}
          style={styles.digit}
        />
        <Text accessible={false} style={styles.colon}>:</Text>
        <TextInput
          ref={minuteInput}
          accessibilityLabel="Minute"
          keyboardType="number-pad"
          returnKeyType="done"
          selectTextOnFocus
          maxLength={2}
          value={draft.minute}
          placeholder="––"
          placeholderTextColor={colors.textMuted}
          onChangeText={(minute) => onChange({ ...draft, minute: minute.replace(/\D/g, "") })}
          style={styles.digit}
        />
        <View style={styles.period}>
          {PERIODS.map((period) => (
            <Pressable
              key={period}
              accessibilityRole="button"
              accessibilityState={{ selected: draft.period === period }}
              onPress={() => onChange({ ...draft, period })}
              style={[styles.periodOption, draft.period === period && styles.selected]}
            >
              <Text style={[styles.periodText, draft.period === period && styles.selectedText]}>{period}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      {value === null && draft.hour && draft.minute ? (
        <Text accessibilityLiveRegion="polite" style={styles.invalidTime}>
          Enter hours 1–12 and minutes 00–59.
        </Text>
      ) : null}
      {!keyboardVisible ? (
        <>
          <GestureDetector gesture={gesture}>
            <View
              collapsable={false}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel="Time of day"
              accessibilityValue={{ text: value ? formatTime12h(value) : "No time selected" }}
              accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
              onAccessibilityAction={({ nativeEvent }) => {
                const minutes = minuteOfDay ?? (isToday ? timeOfDay(now) : 9 * 60);
                const position = minutes / TIME_STRIP_STEP;
                const step = nativeEvent.actionName === "increment" ? Math.floor(position) + 1 : Math.ceil(position) - 1;
                const next = step * TIME_STRIP_STEP;
                if (next >= 0 && next < MINUTES_PER_DAY) onChange(timeDraftFromMinutes(next));
              }}
              onLayout={({ nativeEvent }) => { railWidth.current = nativeEvent.layout.width; }}
              style={styles.rail}
            >
              <View pointerEvents="none" style={styles.railContents}>
                <View style={styles.track} />
                {isToday ? (
                  <>
                    <View style={[styles.past, { width: nowPosition }]} />
                    <View style={[styles.now, { left: nowPosition }]}>
                      <Text style={styles.tickText}>Now</Text>
                      <View style={styles.nowMarker} />
                    </View>
                  </>
                ) : null}
                {TICKS.map(({ left, label }, index) => (
                  <View key={label} style={[styles.tickGroup, { left }, index > 0 && styles.centeredTick]}>
                    <View style={styles.tickMark} />
                    <Text style={styles.tickText}>{label}</Text>
                  </View>
                ))}
                {minuteOfDay !== null ? <View style={[styles.thumb, { left: `${minuteOfDay / MINUTES_PER_DAY * 100}%` }]} /> : null}
              </View>
            </View>
          </GestureDetector>
          {shortcuts.length > 0 ? (
            <View style={styles.shortcuts}>
              {shortcuts.map(({ label, minutes }) => {
                const time = toScheduleTime(minutes);
                const selected = time === value;
                return (
                  <Pressable
                    key={label}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`${label}, ${formatTime12h(time)}`}
                    onPress={() => {
                      haptic.selection();
                      onChange(timeDraftFromMinutes(minutes));
                    }}
                    style={[styles.shortcut, selected && styles.selected]}
                  >
                    <Text style={styles.shortcutLabel}>{label}</Text>
                    <Text style={styles.shortcutTime}>{formatTime12h(time)}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = createThemedStyles({
  panel: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm, gap: spacing.xs },
  headingRow: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  heading: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  headingText: { ...typography.bodyMd, color: colors.textPrimary, fontWeight: "600" },
  remove: { minHeight: 44, justifyContent: "center", marginLeft: spacing.sm },
  removeText: { ...typography.bodyMd, color: colors.textSecondary },
  fields: { flexDirection: "row", alignItems: "center", gap: spacing.xs, flexWrap: "wrap" },
  digit: {
    ...typography.display,
    fontSize: 36,
    lineHeight: 43,
    minWidth: 54,
    minHeight: 48,
    paddingVertical: 0,
    paddingHorizontal: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.accent,
    color: colors.textPrimary,
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },
  colon: { ...typography.display, color: colors.textMuted },
  period: {
    flexDirection: "row",
    marginLeft: spacing.sm,
    padding: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.md,
  },
  periodOption: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: spacing.xs,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: "transparent",
  },
  periodText: { ...typography.bodyMd, color: colors.textSecondary },
  selected: { backgroundColor: colors.accentDim, borderColor: colors.accent },
  selectedText: { color: colors.accent, fontWeight: "700" },
  invalidTime: { ...typography.bodyMd, color: colors.error },
  rail: { marginHorizontal: spacing.sm, minHeight: 53, justifyContent: "flex-start" },
  railContents: { minHeight: 53 },
  track: { position: "absolute", left: 0, right: 0, top: 24, height: 2, backgroundColor: colors.textMuted },
  past: { position: "absolute", left: 0, top: 24, height: 2, backgroundColor: colors.border },
  now: { position: "absolute", top: 0, alignItems: "center", width: 40, marginLeft: -20 },
  nowMarker: { backgroundColor: colors.textMuted, height: 9, width: 1 },
  tickGroup: { position: "absolute", top: 23, gap: 2, alignItems: "flex-start" },
  centeredTick: { width: 48, marginLeft: -24, alignItems: "center" },
  tickMark: { backgroundColor: colors.textMuted, height: 5, width: 1 },
  tickText: { ...typography.numeric, fontSize: 10, color: colors.textSecondary },
  thumb: {
    position: "absolute",
    top: 18,
    marginLeft: -7,
    width: 14,
    height: 14,
    borderRadius: radii.full,
    backgroundColor: colors.accent,
    borderWidth: 2,
    borderColor: colors.bgSurface,
  },
  shortcuts: { flexDirection: "row", gap: spacing.sm },
  shortcut: {
    flex: 1,
    minHeight: 48,
    justifyContent: "center",
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.bgCard,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
  },
  shortcutLabel: { ...typography.bodyMd, color: colors.textSecondary },
  shortcutTime: { ...typography.bodyMd, fontWeight: "700", color: colors.textPrimary },
});
