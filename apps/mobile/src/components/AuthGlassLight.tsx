import { StyleSheet } from "react-native";
import Animated, { useAnimatedProps } from "react-native-reanimated";
import Svg, {
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import type { TiltLight } from "../hooks/useTiltLight";
import { GLASS_P, P_CENTER_X } from "../lib/glassMarkGeometry";

const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedEllipse = Animated.createAnimatedComponent(Ellipse);

/**
 * Live light over the pre-rendered glass P. Phone tilt moves a specular sheen
 * across the glass, brightens the rim facing the light, and slides a violet
 * caustic across the floor the opposite way. Shares the hero image's `cover`
 * framing via `xMidYMid slice`.
 */
export function AuthGlassLight({ light, pitch }: TiltLight) {
  const sheenProps = useAnimatedProps(() => ({
    x: P_CENTER_X - 260 + light.value * 260,
    y: 120 - pitch.value * 90,
  }));
  const rimLeftProps = useAnimatedProps(() => ({
    strokeOpacity: 0.2 + Math.max(0, -light.value) * 0.7,
  }));
  const rimRightProps = useAnimatedProps(() => ({
    strokeOpacity: 0.2 + Math.max(0, light.value) * 0.7,
  }));
  const causticProps = useAnimatedProps(() => ({
    cx: P_CENTER_X + 60 - light.value * 170,
    ry: 34 + pitch.value * 8,
  }));

  return (
    <Svg
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      viewBox="0 0 1024 1536"
      preserveAspectRatio="xMidYMid slice"
    >
      <Defs>
        <ClipPath id="glassP">
          <Path d={GLASS_P} fillRule="evenodd" />
        </ClipPath>
        <LinearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="0" />
          <Stop offset="0.36" stopColor="#ffffff" stopOpacity="0.08" />
          <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0.55" />
          <Stop offset="0.56" stopColor="#ffffff" stopOpacity="0.08" />
          <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </LinearGradient>
        <LinearGradient id="rimLeft" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="1" />
          <Stop offset="0.35" stopColor="#ffffff" stopOpacity="0" />
        </LinearGradient>
        <LinearGradient id="rimRight" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0.65" stopColor="#ffffff" stopOpacity="0" />
          <Stop offset="1" stopColor="#ffffff" stopOpacity="1" />
        </LinearGradient>
        <RadialGradient id="caustic" cx="0.5" cy="0.5" r="0.5">
          <Stop offset="0" stopColor="#9b7bff" stopOpacity="0.32" />
          <Stop offset="0.6" stopColor="#b9a3ff" stopOpacity="0.12" />
          <Stop offset="1" stopColor="#b9a3ff" stopOpacity="0" />
        </RadialGradient>
      </Defs>

      <AnimatedEllipse
        animatedProps={causticProps}
        cx={P_CENTER_X}
        cy={950}
        rx={230}
        ry={34}
        fill="url(#caustic)"
      />

      <G clipPath="url(#glassP)">
        <G rotation={-24} originX={P_CENTER_X} originY={560}>
          <AnimatedRect
            animatedProps={sheenProps}
            x={P_CENTER_X - 260}
            y={120}
            width={520}
            height={900}
            fill="url(#sheen)"
          />
        </G>
        {/* Stroke is centred on the outline; the clip keeps only the inner
            half, so it reads as light catching the bevel. */}
        <AnimatedPath
          animatedProps={rimLeftProps}
          d={GLASS_P}
          fill="none"
          stroke="url(#rimLeft)"
          strokeWidth={14}
        />
        <AnimatedPath
          animatedProps={rimRightProps}
          d={GLASS_P}
          fill="none"
          stroke="url(#rimRight)"
          strokeWidth={14}
        />
      </G>
    </Svg>
  );
}
