import { useEffect } from "react";
import { SensorType, useAnimatedSensor, useFrameCallback, useSharedValue, type SharedValue } from "react-native-reanimated";

/** Tilt (as a fraction of g) that pushes the light fully to one side. */
const FULL_TILT = 0.45;
/** Phone pitch (radians) at which the light sits at its resting height. */
const RESTING_PITCH = Math.PI / 4;
/** Per-frame easing toward the sensor reading; lower is floatier. */
const FOLLOW = 0.08;

export type TiltLight = {
  /** -1 = light from the left, 1 = from the right. */
  light: SharedValue<number>;
  /** -1..1 = low..high. */
  pitch: SharedValue<number>;
};

/**
 * Where the light sits, from phone tilt (gravity sensor). One reading drives
 * the glass P and the wordmark so they move as one object. Frozen under
 * reduced motion.
 */
export function useTiltLight(reducedMotion: boolean): TiltLight {
  const gravity = useAnimatedSensor(SensorType.GRAVITY);
  const light = useSharedValue(0.35);
  const pitch = useSharedValue(0);

  const frame = useFrameCallback(({ timeSinceFirstFrame }) => {
    "worklet";
    const { x, y, z } = gravity.sensor.value;
    const magnitude = Math.hypot(x, y, z);
    let targetLight: number;
    let targetPitch: number;
    if (magnitude > 1) {
      targetLight = Math.max(-1, Math.min(1, -x / magnitude / FULL_TILT));
      const tiltBack = Math.atan2(Math.abs(z), Math.abs(y)) - RESTING_PITCH;
      targetPitch = Math.max(-1, Math.min(1, tiltBack / (Math.PI / 6)));
    } else {
      // No sensor reading (emulator, unsupported device): orbit slowly.
      targetLight = Math.sin(timeSinceFirstFrame / 2600) * 0.7;
      targetPitch = Math.sin(timeSinceFirstFrame / 4100) * 0.4;
    }
    light.value += (targetLight - light.value) * FOLLOW;
    pitch.value += (targetPitch - pitch.value) * FOLLOW;
  }, false);

  useEffect(() => {
    frame.setActive(!reducedMotion);
    return () => frame.setActive(false);
  }, [frame, reducedMotion]);

  return { light, pitch };
}
