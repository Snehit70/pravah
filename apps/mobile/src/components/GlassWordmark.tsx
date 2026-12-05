import Animated, { useAnimatedProps, type SharedValue } from "react-native-reanimated";
import Svg, { ClipPath, Defs, G, LinearGradient, Rect, Stop, Text } from "react-native-svg";
import { fonts } from "../theme/tokens";

const AnimatedRect = Animated.createAnimatedComponent(Rect);

const FONT_SIZE = 56;
const HEIGHT = 68;
/** Baseline, so descender-free "Pravah" sits centred in the box. */
const BASELINE = 52;
/** Sheen band width as a share of the wordmark box. */
const SHEEN_SHARE = 0.55;

/** Glass fill per surface: deep violet on cream, lit lavender on dark. */
const TONES = {
  light: { top: "#5B43A8", middle: "#3F2A7A", bottom: "#2A1B57", sheen: "#F4EFFF" },
  dark: { top: "#D9CCFF", middle: "#B9A3FF", bottom: "#8E74E8", sheen: "#FFFFFF" },
} as const;

type GlassWordmarkProps = {
  width: number;
  /** Where the light sits: -1 = left edge of the word, 1 = right edge. */
  light: SharedValue<number>;
  /** Optional -1..1 tilt that brightens the sheen as the phone leans back. */
  pitch?: SharedValue<number>;
  tone?: keyof typeof TONES;
};

/**
 * "Pravah" cut from the same violet glass as the P: a violet gradient fill
 * with a sheen that slides across the letters as `light` moves.
 */
export function GlassWordmark({ width, light, pitch, tone = "light" }: GlassWordmarkProps) {
  const colors = TONES[tone];
  const sheenWidth = width * SHEEN_SHARE;
  const sheenProps = useAnimatedProps(() => ({
    x: (width - sheenWidth) / 2 + light.value * (width / 2),
    opacity: 0.75 + (pitch?.value ?? 0) * 0.2,
  }));

  const word = (fill: string) => (
    <Text
      x={width / 2}
      y={BASELINE}
      textAnchor="middle"
      fontFamily={fonts.serif}
      fontSize={FONT_SIZE}
      letterSpacing={-1.6}
      fill={fill}
    >
      Pravah
    </Text>
  );

  return (
    <Svg width={width} height={HEIGHT} pointerEvents="none">
      <Defs>
        <LinearGradient id="wordGlass" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={colors.top} />
          <Stop offset="0.55" stopColor={colors.middle} />
          <Stop offset="1" stopColor={colors.bottom} />
        </LinearGradient>
        <LinearGradient id="wordSheen" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={colors.sheen} stopOpacity="0" />
          <Stop offset="0.42" stopColor={colors.sheen} stopOpacity="0.15" />
          <Stop offset="0.5" stopColor={colors.sheen} stopOpacity="0.9" />
          <Stop offset="0.58" stopColor={colors.sheen} stopOpacity="0.15" />
          <Stop offset="1" stopColor={colors.sheen} stopOpacity="0" />
        </LinearGradient>
        <ClipPath id="wordClip">{word("#000")}</ClipPath>
      </Defs>

      {word("url(#wordGlass)")}

      <G clipPath="url(#wordClip)">
        <G rotation={-24} originX={width / 2} originY={HEIGHT / 2}>
          <AnimatedRect
            animatedProps={sheenProps}
            x={(width - sheenWidth) / 2}
            y={-HEIGHT}
            width={sheenWidth}
            height={HEIGHT * 3}
            fill="url(#wordSheen)"
          />
        </G>
      </G>
    </Svg>
  );
}
