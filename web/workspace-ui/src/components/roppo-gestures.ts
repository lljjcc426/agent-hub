// Seconds. The first three keep the original interaction order.
export const gestureDuration = {
  wave: 1.22, bounce: 0.88, spin: 1.04, wink: 0.92,
  heart: 1.42, bow: 1.12, peek: 1.57, dance: 1.68,
};
export type Gesture = keyof typeof gestureDuration;
export const gestures = Object.keys(gestureDuration) as Gesture[];

const ease = (t: number) => {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
};

// Offsets are percentages of the body (or the hand itself), rotations in degrees.
// Each motion starts and ends at rest and composes with the live gaze springs.
export function gesturePose(kind: Gesture, seconds: number) {
  const t = Math.min(1, Math.max(0, seconds / gestureDuration[kind]));
  const ramp = (a: number, b: number) => ease((t - a) / (b - a));
  const hold = (a: number, b: number, c: number, d: number) => ramp(a, b) - ramp(c, d);
  const weight = hold(0, 0.19, 0.76, 1);
  const pose = {
    weight, x: 0, y: 0, yaw: 0, tilt: 0, pitch: 0, stretch: 0,
    lid: 1, wink: 0, happy: false, wave: 0, arms: 0,
    leftX: 0, leftY: 0, rightX: 0, rightY: 0, accent: 0, rise: 0,
  };
  switch (kind) {
    case 'wave':
      pose.happy = weight > 0.4;
      pose.tilt = -8 * weight;
      pose.wave = (-45 + 32 * Math.sin(t * Math.PI * 6)) * weight;
      break;
    case 'bounce': {
      // Compress before takeoff and on each landing. The second jump is smaller.
      const flight = (start: number, end: number) => {
        const u = (t - start) / (end - start);
        return Math.max(0, 4 * u * (1 - u));
      };
      pose.y = -14 * flight(0.16, 0.57) - 5 * flight(0.68, 0.89);
      pose.stretch = -0.14 * hold(0, 0.11, 0.11, 0.22) + 0.06 * hold(0.16, 0.22, 0.26, 0.38)
        - 0.13 * hold(0.53, 0.62, 0.62, 0.73) - 0.05 * hold(0.86, 0.91, 0.91, 1);
      pose.happy = t > 0.18 && t < 0.69;
      break;
    }
    case 'spin':
      pose.yaw = -18 * ramp(0, 0.17) + 386 * ramp(0.17, 0.8) - 8 * ramp(0.8, 1);
      pose.y = -8 * Math.sin(ramp(0.16, 0.81) * Math.PI);
      pose.stretch = -0.07 * hold(0.74, 0.83, 0.84, 1);
      break;
    case 'wink':
      pose.tilt = -12 * weight;
      pose.wink = hold(0.14, 0.29, 0.57, 0.72);
      pose.accent = hold(0.21, 0.39, 0.54, 0.87);
      pose.rise = hold(0.21, 0.87, 0.87, 1);
      break;
    case 'heart':
      pose.happy = weight > 0.5;
      pose.arms = weight;
      pose.leftX = 85 * weight;
      pose.rightX = -70 * weight;
      pose.leftY = pose.rightY = -54 * weight;
      pose.tilt = -5 * weight;
      pose.accent = hold(0.17, 0.33, 0.68, 0.9);
      pose.rise = hold(0.42, 0.95, 0.95, 1);
      break;
    case 'bow': {
      const dip = hold(0.09, 0.39, 0.54, 0.87);
      pose.pitch = -30 * dip;
      pose.stretch = -0.14 * dip + 0.035 * hold(0.75, 0.89, 0.89, 1);
      pose.lid = 1 - 0.88 * dip;
      pose.arms = weight;
      pose.leftX = 42 * dip;
      pose.rightX = -38 * dip;
      break;
    }
    case 'peek': {
      const cover = hold(0.03, 0.22, 0.65, 0.82);
      const peek = hold(0.33, 0.45, 0.55, 0.67);
      pose.arms = weight;
      pose.leftX = 105 * cover;
      pose.rightX = -72 * cover;
      pose.leftY = -181 * cover;
      pose.rightY = -181 * cover + 114 * peek;
      pose.tilt = 10 * peek - 5 * cover;
      pose.stretch = -0.08 * cover + 0.07 * hold(0.68, 0.81, 0.84, 1);
      pose.happy = t > 0.71 && t < 0.92;
      break;
    }
    case 'dance': {
      const swing = Math.sin(t * Math.PI * 4) * weight;
      pose.happy = weight > 0.4;
      pose.arms = weight;
      pose.tilt = 13 * swing;
      pose.x = -4 * swing;
      pose.y = -7 * Math.abs(swing);
      pose.leftX = -40 * weight;
      pose.rightX = 34 * weight;
      pose.leftY = -105 * (weight + swing);
      pose.rightY = -105 * (weight - swing);
      break;
    }
  }
  return pose;
}
