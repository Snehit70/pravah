import { StatusBar } from "expo-status-bar";
import { Pressable, SafeAreaView, Text, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useEffect } from "react";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { getThemeRuntimeSnapshot } from "../theme/themeRuntime";
import { createThemedStyles } from "../theme/themeRuntime";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { useTiltLight } from "../hooks/useTiltLight";
import { GlassMark } from "./GlassMark";
import { GlassWordmark } from "./GlassWordmark";
import { GridBackground } from "./GridBackground";

/** Where the sheen rests when motion is reduced: lit, not mid-sweep. */
const RESTING_LIGHT = 0.35;
/** Just past the word's edges, so each sweep starts and ends off the glass. */
const SWEEP_EDGE = 1.4;
const MAX_WORDMARK_WIDTH = 320;
const MARK_HEIGHT = 156;
/** How far tilting the phone pushes the sweeping light, on the -1..1 scale. */
const TILT_REACH = 0.6;

type BootScreenProps = {
  /**
   * What is happening, when it is worth saying (signing out, an error, an
   * upload). Without one the screen is a plain loading state: the wordmark
   * and its sweeping light, nothing else.
   */
  title?: string;
  detail?: string;
  actionLabel?: string;
  onActionPress?: () => void;
  /** Quieter text actions under the main one. */
  secondaryActions?: { label: string; onPress: () => void }[];
  /** While true, every action is disabled and reads as busy. */
  busy?: boolean;
  /** An error to show above the actions, read out when it appears. */
  notice?: string | null;
};

export function BootScreen({
  title,
  detail,
  actionLabel,
  onActionPress,
  secondaryActions,
  busy = false,
  notice,
}: BootScreenProps) {
  const reducedMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const dark = getThemeRuntimeSnapshot().appearance === "dark";
  const sweep = useSharedValue(reducedMotion ? RESTING_LIGHT : -SWEEP_EDGE);
  const tilt = useTiltLight(reducedMotion);

  // The light sweeping across the glass is the progress indicator.
  useEffect(() => {
    if (reducedMotion) {
      sweep.value = RESTING_LIGHT;
      return;
    }
    sweep.value = -SWEEP_EDGE;
    sweep.value = withRepeat(
      withSequence(
        withDelay(250, withTiming(SWEEP_EDGE, { duration: 1500, easing: Easing.inOut(Easing.cubic) })),
        withTiming(-SWEEP_EDGE, { duration: 0 }),
      ),
      -1,
    );
  }, [sweep, reducedMotion]);

  // Tilting the phone leans the sweep, as on the sign-in screen. The tilt hook
  // is frozen under reduced motion, so this stays at rest there.
  const light = useDerivedValue(() =>
    reducedMotion ? RESTING_LIGHT : sweep.value + tilt.light.value * TILT_REACH,
  );

  const wordmarkWidth = Math.min(MAX_WORDMARK_WIDTH, width - spacing.xl * 2);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style={dark ? "light" : "dark"} />
      <GridBackground />
      <Animated.View
        entering={reducedMotion ? undefined : FadeIn.duration(500)}
        style={styles.content}
      >
        <View
          accessible
          accessibilityRole={title ? "header" : "progressbar"}
          accessibilityLabel={title ? "Pravah" : "Loading Pravah"}
          style={styles.brand}
        >
          <GlassMark height={MARK_HEIGHT} light={light} />
          <Animated.View entering={reducedMotion ? undefined : FadeIn.delay(200).duration(600)}>
            <GlassWordmark
              width={wordmarkWidth}
              light={light}
              pitch={tilt.pitch}
              tone={dark ? "dark" : "light"} />
          </Animated.View>
        </View>
        {title ? (
          <View style={styles.copy}>
            <Text style={styles.title}>{title}</Text>
            {detail ? <Text style={styles.detail}>{detail}</Text> : null}
          </View>
        ) : null}
        {notice ? (
          <Text style={styles.notice} accessibilityRole="alert" accessibilityLiveRegion="assertive">
            {notice}
          </Text>
        ) : null}
        {actionLabel && onActionPress ? (
          <Pressable
            onPress={onActionPress}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
            accessibilityState={{ disabled: busy, busy }}
            style={({ pressed }) => [styles.actionButton, (pressed || busy) && { opacity: 0.72 }]}
          >
            <Text style={styles.actionText}>{actionLabel}</Text>
          </Pressable>
        ) : null}
        {secondaryActions?.length ? (
          <View style={styles.secondaryActions}>
            {secondaryActions.map((action) => (
              <Pressable
                key={action.label}
                onPress={action.onPress}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                accessibilityState={{ disabled: busy }}
                hitSlop={8}
                style={({ pressed }) => [styles.secondaryAction, (pressed || busy) && { opacity: 0.6 }]}
              >
                <Text style={styles.secondaryActionText}>{action.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = createThemedStyles({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingHorizontal: spacing.xl,
    justifyContent: "center",
  },
  content: {
    alignItems: "center",
    gap: spacing.lg,
  },
  brand: {
    alignItems: "center",
  },
  copy: {
    alignItems: "center",
    gap: spacing.xs,
    maxWidth: 320,
  },
  title: {
    color: colors.textPrimary,
    ...typography.title,
    textAlign: "center",
  },
  detail: {
    color: colors.textSecondary,
    ...typography.bodyMd,
    textAlign: "center",
  },
  notice: {
    color: colors.error,
    ...typography.bodyMd,
    textAlign: "center",
    maxWidth: 320,
  },
  actionButton: {
    minHeight: 44,
    minWidth: 160,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.md,
    borderCurve: "continuous",
    backgroundColor: colors.accent,
    paddingHorizontal: spacing.xl,
  },
  actionText: {
    color: colors.textInverse,
    ...typography.title,
  },
  secondaryActions: {
    alignItems: "center",
    gap: spacing.xs,
  },
  secondaryAction: {
    paddingVertical: spacing.xs,
  },
  secondaryActionText: {
    color: colors.textMuted,
    ...typography.bodyMd,
  },
});
