import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import type { ToastState } from "../hooks/useWorkspaceState";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";
import { AlertCircleIcon, CloseIcon, InfoCircleIcon } from "./UiIcons";

/**
 * The floating app toast. The workspace renders one, and so does Settings:
 * Settings is a full-screen modal that would hide the workspace's toast.
 */
export function AppToast({ toast, onDismiss, top }: { toast: ToastState | null; onDismiss: () => void; top: number }) {
  const reducedMotion = useReducedMotion();
  if (!toast) return null;
  return (
    <Animated.View
      entering={reducedMotion ? undefined : FadeIn.duration(200)}
      accessibilityLiveRegion={toast.kind === "error" ? "assertive" : "polite"}
      style={[styles.toastWrap, { top }]}
    >
      <View style={[styles.toastCard, toast.kind === "error" ? styles.toastError : styles.toastInfo]}>
        {toast.kind === "error" ? (
          <AlertCircleIcon color={colors.error} size={18} />
        ) : (
          <InfoCircleIcon color={colors.accent} size={18} />
        )}
        <Text style={styles.toastText}>{toast.message}</Text>
        {toast.action ? (
          <Pressable
            onPress={() => {
              onDismiss();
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
          onPress={onDismiss}
          hitSlop={14}
          accessibilityRole="button"
          accessibilityLabel="Dismiss notification"
          style={({ pressed }) => [styles.toastDismiss, pressed && { opacity: 0.6 }]}
        >
          <CloseIcon color={colors.textMuted} size={18} strokeWidth={1.9} />
        </Pressable>
      </View>
    </Animated.View>
  );
}

const styles = createThemedStyles({
  // Absolutely positioned under the header; floats over content.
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
});
