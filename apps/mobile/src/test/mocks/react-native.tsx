/* eslint-disable react-refresh/only-export-components */
import React from "react";
import { vi } from "vitest";

type AnyProps = Record<string, unknown> & { children?: React.ReactNode };

const STRIP_KEYS = new Set([
  "style", "contentContainerStyle", "hitSlop", "pointerEvents", "activeOpacity",
  "keyboardShouldPersistTaps", "showsVerticalScrollIndicator", "showsHorizontalScrollIndicator",
  "bounces", "overScrollMode", "removeClippedSubviews", "accessible", "onLayout",
  "accessibilityHint", "numberOfLines", "ellipsizeMode", "resizeMode", "behavior",
  "keyboardVerticalOffset", "animationType", "transparent", "statusBarTranslucent",
  "onRequestClose", "testOnly_pressed", "android_ripple", "placeholderTextColor",
  "autoCorrect", "autoCapitalize", "multiline", "returnKeyType", "blurOnSubmit",
  "selectTextOnFocus", "secureTextEntry", "keyboardType", "autoFocus", "maxLength",
  "editable", "textAlignVertical", "scrollEnabled", "nestedScrollEnabled",
  "stickySectionHeadersEnabled", "keyExtractor", "renderItem", "presentationStyle",
  "hardwareAccelerated", "accessibilityElementsHidden", "importantForAccessibility",
  "collapsable", "onContentSizeChange", "scrollEventThrottle", "accessibilityViewIsModal",
  "refreshControl", "clearButtonMode", "entering", "exiting", "layout", "horizontal", "submitBehavior", "onAccessibilityAction",
]);

function mapProps(rest: AnyProps) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (STRIP_KEYS.has(key)) continue;
    if (key === "testID") out["data-testid"] = value;
    else if (key === "accessibilityLabel") out["aria-label"] = value;
    else if (key === "accessibilityRole") out.role = value;
    else if (key === "accessibilityLiveRegion") out["aria-live"] = value;
    else if (key === "accessibilityState") {
      const s = value as { selected?: boolean; checked?: boolean; disabled?: boolean } | undefined;
      if (s?.selected !== undefined) out["aria-selected"] = s.selected;
      if (s?.checked !== undefined) out["aria-checked"] = s.checked;
      if (s?.disabled !== undefined) out.disabled = s.disabled;
    } else if (key === "accessibilityValue") {
      const v = value as { text?: string } | undefined;
      if (v?.text !== undefined) out["aria-valuetext"] = v.text;
    } else if (key === "accessibilityActions") {
      out["data-accessibility-actions"] = JSON.stringify(value);
    } else out[key] = value;
  }
  return out;
}

export const View = ({ children, ...rest }: AnyProps) =>
  React.createElement("div", mapProps(rest), children);

export const Text = ({ children, ...rest }: AnyProps) =>
  React.createElement("span", mapProps(rest), children);

export const Pressable = ({ children, ...rest }: AnyProps) => {
  const { onPress, onLongPress, onAccessibilityAction: _, delayLongPress: __, disabled, ...safe } = mapProps(rest) as Record<string, unknown> & {
    onPress?: (e: unknown) => void;
    onLongPress?: (e: unknown) => void;
    onAccessibilityAction?: unknown;
    delayLongPress?: unknown;
    disabled?: boolean;
  };
  const content = typeof children === "function"
    ? (children as (s: { pressed: boolean }) => React.ReactNode)({ pressed: false })
    : children;
  return React.createElement("div", {
    tabIndex: disabled ? -1 : 0,
    role: "button",
    ...safe,
    ...(disabled ? { "aria-disabled": "true" } : {}),
    onClick: (e: { stopPropagation?: () => void }) => {
      e.stopPropagation?.();
      if (!disabled) onPress?.(e);
    },
    onContextMenu: onLongPress ? (e: unknown) => { if (!disabled) onLongPress(e); } : undefined,
  }, content);
};

export const TouchableOpacity = Pressable;

export const TextInput = React.forwardRef(
  ({ onChangeText, onSubmitEditing, value, placeholder, ...rest }: AnyProps & {
    onChangeText?: (t: string) => void;
    onSubmitEditing?: () => void;
    value?: string;
    placeholder?: string;
  }, ref: React.Ref<HTMLInputElement>) =>
    React.createElement("input", {
      ref,
      ...mapProps(rest),
      value: value ?? "",
      placeholder,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(e.target.value),
      onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") onSubmitEditing?.();
      },
    }),
);

export const ScrollView = React.forwardRef(
  ({ children, ...rest }: AnyProps, ref: React.Ref<{ scrollTo: () => void; scrollToEnd: () => void }>) => {
    React.useImperativeHandle(ref, () => ({ scrollTo: vi.fn(), scrollToEnd: vi.fn() }));
    return React.createElement("div", mapProps(rest), children);
  },
);

export const flatListState: {
  onMomentumScrollEnd: ((e: { nativeEvent: { contentOffset: { x: number } } }) => void) | null;
  snapToInterval: number;
} = { onMomentumScrollEnd: null, snapToInterval: 344 };

export function FlatList<T>({ data = [], renderItem, ListHeaderComponent, ListEmptyComponent, ListFooterComponent, onMomentumScrollEnd, snapToInterval }: {
  data?: T[];
  renderItem: (info: { item: T; index: number }) => React.ReactNode;
  ListHeaderComponent?: React.ReactNode;
  ListEmptyComponent?: React.ReactNode;
  ListFooterComponent?: React.ReactNode;
  onMomentumScrollEnd?: (e: { nativeEvent: { contentOffset: { x: number } } }) => void;
  snapToInterval?: number;
}) {
  if (onMomentumScrollEnd) flatListState.onMomentumScrollEnd = onMomentumScrollEnd;
  if (snapToInterval) flatListState.snapToInterval = snapToInterval;
  return React.createElement(
    "div",
    {},
    ListHeaderComponent,
    data.length === 0 ? ListEmptyComponent : data.map((item, index) =>
      React.createElement(React.Fragment, { key: index }, renderItem({ item, index })),
    ),
    ListFooterComponent,
  );
}

export const Modal = ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
  visible ? React.createElement("div", { "data-testid": "modal" }, children) : null;

export const Image = ({ source, ...rest }: AnyProps & { source?: { uri?: string } }) =>
  React.createElement("img", { ...mapProps(rest), src: source?.uri, alt: (rest.accessibilityLabel ?? rest.alt) as string | undefined });

export const KeyboardAvoidingView = View;
export const ActivityIndicator = ({ ...rest }: AnyProps) => React.createElement("div", { role: "progressbar", ...mapProps(rest) });
export const RefreshControl = () => null;
export const Switch = ({ value, onValueChange, ...rest }: AnyProps & { value?: boolean; onValueChange?: (v: boolean) => void }) =>
  React.createElement("input", { type: "checkbox", checked: Boolean(value), onChange: (e: React.ChangeEvent<HTMLInputElement>) => onValueChange?.(e.target.checked), ...mapProps(rest) });

export const StyleSheet = {
  create: <T extends Record<string, unknown>>(styles: T): T => styles,
  flatten: <T,>(style: T): T => style,
  hairlineWidth: 1,
  absoluteFill: {},
  absoluteFillObject: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
};

const AnimatedValue = class {
  constructor(public _value: number) {}
  setValue(v: number) { this._value = v; }
  stopAnimation = vi.fn((cb?: (v: number) => void) => cb?.(this._value));
  interpolate() { return 0; }
};
export const Animated = {
  View,
  Text,
  Value: AnimatedValue,
  timing: () => ({ start: (cb?: () => void) => cb?.() }),
  spring: () => ({ start: (cb?: () => void) => cb?.() }),
  parallel: () => ({ start: (cb?: () => void) => cb?.() }),
  sequence: () => ({ start: (cb?: () => void) => cb?.() }),
  loop: () => ({ start: () => {}, stop: () => {} }),
};

export const Easing = { out: () => () => 0, in: () => () => 0, cubic: {}, quad: {} };
export const Platform = { OS: "android" as "android" | "ios" | "web", select: <T,>(o: { android?: T; ios?: T; default?: T }) => o.android ?? o.default };
export const useWindowDimensions = () => ({ width: 390, height: 844, scale: 2, fontScale: 1 });
export const useColorScheme = () => "light" as const;
export const Dimensions = { get: () => ({ width: 390, height: 844 }) };
export const Appearance = { getColorScheme: () => "light" as const, setColorScheme: vi.fn(), addChangeListener: vi.fn(() => ({ remove: vi.fn() })) };
export const AppState = { currentState: "active", addEventListener: vi.fn(() => ({ remove: vi.fn() })) };
export const BackHandler = { addEventListener: vi.fn(() => ({ remove: vi.fn() })) };
export const Keyboard = { dismiss: vi.fn(), addListener: vi.fn(() => ({ remove: vi.fn() })) };
export const AccessibilityInfo = {
  announceForAccessibility: vi.fn(),
  isReduceMotionEnabled: vi.fn(async () => false),
  addEventListener: vi.fn(() => ({ remove: vi.fn() })),
};
export const InteractionManager = { runAfterInteractions: (fn: () => void) => { fn(); return { cancel: vi.fn() }; } };
export const Share = { share: vi.fn(async () => ({ action: "sharedAction" })) };
export const Linking = { openURL: vi.fn(async () => undefined) };
