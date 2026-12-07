import React from "react";
import { vi } from "vitest";

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

vi.mock("../lib/taskImageInput", () => ({ taskImageInput: null }));

vi.mock("expo-clipboard", () => ({
  ContentType: { IMAGE: "image", PLAIN_TEXT: "plain-text" },
  addClipboardListener: vi.fn(() => ({ remove: vi.fn() })),
  hasImageAsync: vi.fn(async () => false),
  getStringAsync: vi.fn(async () => ""),
  setStringAsync: vi.fn(async () => undefined),
  getImageAsync: vi.fn(async () => null),
}));

vi.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: { Success: "success", Error: "error", Warning: "warning" },
  impactAsync: vi.fn(async () => undefined),
  notificationAsync: vi.fn(async () => undefined),
  selectionAsync: vi.fn(async () => undefined),
}));

vi.mock("react-native-reanimated", async () => {
  const { FlatList, ScrollView, Text, View } = await import("react-native");
  const animBuilder: Record<string, unknown> = {};
  for (const m of ["duration", "delay", "easing", "springify", "damping", "stiffness", "withInitialValues", "build"]) {
    animBuilder[m] = () => animBuilder;
  }
  return {
    __esModule: true,
    default: {
      View,
      Text,
      ScrollView,
      FlatList,
      createAnimatedComponent: <T,>(C: T) => C,
    },
    Easing: { in: (f: unknown) => f, out: (f: unknown) => f, inOut: (f: unknown) => f, bezier: () => "bezier", quad: {}, cubic: {}, linear: {} },
    Extrapolation: { CLAMP: "clamp", EXTEND: "extend", IDENTITY: "identity" },
    FadeIn: animBuilder,
    FadeInDown: animBuilder,
    FadeInUp: animBuilder,
    FadeOut: animBuilder,
    LinearTransition: animBuilder,
    Layout: animBuilder,
    interpolate: () => 0,
    interpolateColor: () => "#000",
    useAnimatedRef: () => ({ current: null }),
    useAnimatedScrollHandler: () => () => {},
    useScrollOffset: () => ({ value: 0 }),
    scrollTo: () => {},
    useAnimatedProps: (fn: () => object) => fn(),
    useAnimatedStyle: (fn: () => object) => fn(),
    useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
    useSharedValue: (value: number) => {
      const sv = { value, get: () => sv.value, set: (v: number) => { sv.value = v; } };
      return sv;
    },
    withSequence: (...values: unknown[]) => values.at(-1),
    withSpring: (v: number) => v,
    withTiming: (v: number, _c?: unknown, cb?: (ok: boolean) => void) => { cb?.(true); return v; },
    withRepeat: (v: number) => v,
    withDelay: (_d: number, v: number) => v,
    runOnJS: (fn: (...a: unknown[]) => unknown) => fn,
  };
});

vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
}));

vi.mock("react-native-worklets", () => ({ scheduleOnRN: (fn: (...a: unknown[]) => unknown, ...a: unknown[]) => fn(...a) }));

vi.mock("react-native-gesture-handler", () => {
  const chain = () => {
    const g: Record<string, unknown> = {};
    for (const m of [
      "enabled", "activeOffsetX", "activeOffsetY", "failOffsetX", "failOffsetY",
      "minDistance", "numberOfTaps", "maxPointers", "runOnJS", "hitSlop",
      "onBegin", "onStart", "onUpdate", "onEnd", "onFinalize",
    ]) {
      g[m] = () => g;
    }
    return g;
  };
  return {
    GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
    GestureDetector: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
    Gesture: {
      Pan: chain,
      Pinch: chain,
      Tap: chain,
      LongPress: chain,
      Simultaneous: chain,
      Exclusive: chain,
      Race: chain,
    },
  };
});

vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
  SafeAreaView: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardProvider: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
  KeyboardAvoidingView: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
  useKeyboardState: (selector: (s: { isVisible: boolean; height: number }) => unknown) =>
    selector({ isVisible: false, height: 0 }),
}));

vi.mock("expo-blur", () => ({
  BlurView: ({ children }: { children?: React.ReactNode }) => React.createElement("div", { "data-testid": "blur-view" }, children),
}));

vi.mock("expo-image", () => ({
  Image: Object.assign(
    ({ source, ...rest }: { source?: { uri?: string }; [key: string]: unknown }) =>
      React.createElement("img", {
        src: source?.uri,
        alt: (rest.accessibilityLabel ?? rest.alt) as string | undefined,
        "aria-label": rest.accessibilityLabel as string | undefined,
      }),
    { prefetch: vi.fn(async () => true) },
  ),
}));

vi.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
}));

const asyncMemory = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (k: string) => asyncMemory.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => { asyncMemory.set(k, v); }),
    removeItem: vi.fn(async (k: string) => { asyncMemory.delete(k); }),
    clear: vi.fn(async () => { asyncMemory.clear(); }),
  },
}));
