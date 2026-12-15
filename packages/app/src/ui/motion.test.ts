// The shared indicator clock (indicator-motion/steps.ts, synced-loader/state.ts).
//   nsh test src/ui/motion.test.ts
import type { MotionSpec } from "nsh";
import { expect, test } from "nsh/test";
import { indicatorPhase, indicatorSteps, INDICATOR_STEP_MS, MOTION, playShimmerSweep, shimmerTrack } from "./motion";

test("indicator steps: thirty a second, the ring's 900 ms turn in 27", () => {
  expect(indicatorSteps(MOTION.statusRingPeriod)).toBe(27);
  expect(indicatorSteps(10)).toBe(1);
});

test("indicator phase: the step on the shared clock and the time to the next one, at least 1 ms", () => {
  const period = MOTION.syncedLoaderPeriod;
  const at = (now: number) => indicatorPhase(now, period, MOTION.syncedLoaderSteps);
  expect(at(0).step).toBe(0);
  expect(Math.abs(at(0).remainingMs - period / 6)).toBeLessThan(1e-6);
  expect(at(period * 1000 + period / 2).step).toBe(3);
  expect(Math.abs(at(period * 1000 + period / 2).remainingMs - period / 6)).toBeLessThan(1e-6);
  expect(at(period / 6 - 0.25).step).toBe(0);
  expect(at(period / 6 - 0.25).remainingMs).toBe(1);
  expect(at(period - 1).step).toBe(5);
});

test("a shimmer mounted mid-sweep wraps to the start of the track", async () => {
  const passes: MotionSpec[] = [];
  const stop = playShimmerSweep({
    play: async (spec) => {
      if (typeof spec !== "string") passes.push(spec);
      return { finished: true };
    },
    stop: () => {},
  }, -20, 80, 10, 145);
  await Promise.resolve();
  await Promise.resolve();
  expect(passes.map((pass) => pass.keyframes)).toEqual([
    { translateX: [20, 20] },
    { translateX: [30, 80] },
    { translateX: [-20, 80] },
  ]);
  expect(passes[1]?.duration).toBe(5 * INDICATOR_STEP_MS);
  expect(passes[1]?.iterations).toBeUndefined();
  expect(passes[2]?.iterations).toBe("infinite");
  stop();
});

test("the shimmer's track follows the labels: a band before the label to the end of the secondary label, longer as either grows", () => {
  // A label alone: the band (a fifth of the span, 42 to 120) sits before it and the track ends with it.
  expect(shimmerTrack({ x: 10, width: 100 }, null)).toEqual({ from: 10 - 42, length: 100 + 42, band: 42 });
  expect(shimmerTrack({ x: 10, width: 400 }, null)).toEqual({ from: 10 - 88, length: 400 + 88, band: 88 });
  expect(shimmerTrack({ x: 0, width: 900 }, null).band).toBe(120);
  // A secondary label, once measured, extends it: the track ends at its end.
  const both = shimmerTrack({ x: 10, width: 100 }, { x: 118, width: 300 });
  expect(both.length - both.band).toBe(118 + 300 - 10);
  expect(both.from + both.length).toBe(118 + 300);
  // A growing label moves the track's end, never its start.
  const grown = shimmerTrack({ x: 10, width: 130 }, null);
  expect(grown.from).toBe(10 - 42);
  expect(grown.from + grown.length).toBe(10 + 130);
});

test("a sweep played in phase (0 to 1) is the sweep over the track, scaled by the track's length", async () => {
  // The shimmer plays one sweep in phase and gives the track as values, so a growing label moves the band without a restart:
  // every keyframe of the absolute sweep is the phase's keyframe, scaled and moved.
  const play = async (from: number, to: number, steps: number, now: number) => {
    const passes: MotionSpec[] = [];
    const stop = playShimmerSweep({ play: async (spec) => (typeof spec !== "string" && passes.push(spec), { finished: true }), stop: () => {} }, from, to, steps, now);
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    stop();
    return passes;
  };
  for (const [steps, now] of [[10, 145], [27, 123_456], [46, 1_700_000_000_123], [1, 77]] as const) {
    const absolute = await play(-37.5, 412.25, steps, now);
    const phase = await play(0, 1, steps, now);
    expect(absolute.length).toBe(phase.length);
    for (const [index, pass] of absolute.entries()) {
      expect(pass.duration).toBe(phase[index]!.duration);
      expect(pass.iterations).toBe(phase[index]!.iterations);
      const [from, to] = (pass.keyframes as { translateX: number[] }).translateX;
      const [phaseFrom, phaseTo] = (phase[index]!.keyframes as { translateX: number[] }).translateX;
      expect(Math.abs(from! - (-37.5 + phaseFrom! * 449.75))).toBeLessThan(1e-9);
      expect(Math.abs(to! - (-37.5 + phaseTo! * 449.75))).toBeLessThan(1e-9);
    }
  }
});
