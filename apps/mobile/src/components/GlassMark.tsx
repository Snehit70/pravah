import Animated, { useAnimatedProps, type SharedValue } from "react-native-reanimated";
import Svg, {
  ClipPath,
  Defs,
  Ellipse,
  G,
  Image,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import GLASS_P_IMAGE from "../assets/images/glass-p.png";
import { GLASS_P, P_CENTER_X } from "../lib/glassMarkGeometry";

const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedEllipse = Animated.createAnimatedComponent(Ellipse);

/**
 * `glass-p.png` is the P cut out of `auth-hero.jpg` with an alpha mask; this
 * is where it sat in the render's 1024×1536 space. Recut both together.
 */
const CUTOUT = { x: 298, y: 224, width: 490, height: 698 };
/** Centred on the P and wide enough that the caustic never hits an edge. */
const VIEW = { x: 220, y: 210, width: 640, height: 790 };

type GlassMarkProps = {
  height: number;
  /** Where the light sits: -1 = left, 1 = right. */
  light: SharedValue<number>;
};

/**
 * The glass P from the sign-in render, cut out so it sits on any surface. A
 * sheen crosses it and a violet caustic slides across the floor the other way
 * as `light` moves.
 */
export function GlassMark({ height, light }: GlassMarkProps) {
  const width = (height * VIEW.width) / VIEW.height;

  const sheenProps = useAnimatedProps(() => ({
    x: P_CENTER_X - 260 + light.value * 300,
  }));
  const causticProps = useAnimatedProps(() => ({
    cx: P_CENTER_X - light.value * 90,
    opacity: 1 - Math.min(1, Math.abs(light.value)) * 0.4,
  }));

  return (
    <Svg
      width={width}
      height={height}
      viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`}
      pointerEvents="none"
    >
      <Defs>
        <ClipPath id="markP">
          <Path d={GLASS_P} fillRule="evenodd" />
        </ClipPath>
        <LinearGradient id="markSheen" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="0" />
          <Stop offset="0.38" stopColor="#ffffff" stopOpacity="0.1" />
          <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0.6" />
          <Stop offset="0.6" stopColor="#ffffff" stopOpacity="0.1" />
          <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </LinearGradient>
        <RadialGradient id="markCaustic" cx="0.5" cy="0.5" r="0.5">
          <Stop offset="0" stopColor="#9b7bff" stopOpacity="0.42" />
          <Stop offset="0.55" stopColor="#b9a3ff" stopOpacity="0.16" />
          <Stop offset="1" stopColor="#b9a3ff" stopOpacity="0" />
        </RadialGradient>
      </Defs>

      <AnimatedEllipse
        animatedProps={causticProps}
        cx={P_CENTER_X}
        cy={935}
        rx={170}
        ry={30}
        fill="url(#markCaustic)"
      />

      <Image href={GLASS_P_IMAGE} {...CUTOUT} preserveAspectRatio="none" />
      {/* The traced outline sits just inside the glass, so the sheen never spills. */}
      <G clipPath="url(#markP)">
        <G rotation={-24} originX={P_CENTER_X} originY={560}>
          <AnimatedRect
            animatedProps={sheenProps}
            x={P_CENTER_X - 260}
            y={120}
            width={520}
            height={900}
            fill="url(#markSheen)"
          />
        </G>
      </G>
    </Svg>
  );
}
