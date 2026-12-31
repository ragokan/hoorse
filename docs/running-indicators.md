# Running indicators

NSH has a [running status ring](../packages/app/src/ui/controls/status.tsx) and a [tool-call shimmer](../packages/app/src/features/timeline/rows/expandable-badge.tsx). Trustme's working [face](trustme.md#faces) moves its eyes.

## The rule

Hand perpetual motion to the platform animation engine once. Animate only `transform` and `opacity`; don't drive frames through app state, `requestAnimationFrame`, or per-frame timers.

Use a shared visibility policy: an indicator in a retained but non-visible panel, in a hidden window, or in a backgrounded app should draw its resting frame and stop animating. System Reduce Motion does not disable these indicators ([design constraints](design.md#constraints)).

## Frames

Even off the app thread, each visual update can recompose the window. Step indicators rather than keeping an otherwise idle window redrawing at 60 or 120 Hz. The ring takes 27 steps per 900 ms; a shimmer pass takes a whole number of 1/30-second steps and enters from before the label. Keep new stepped indicators on the same clock so their updates land together rather than interleaving.

## Measuring

Hold a turn running without streaming output, with both the ring and shimmer visible. Compare a fixed interval against a still baseline. Check that their steps land together, that motion stops when visibility gates it, and that Reduce Motion does not stop it.

- **Android:** Compare frame counts from `adb shell dumpsys gfxinfo <package>` and vsync spacing from its `framestats` output. Compare per-thread CPU deltas from `/proc/<pid>/task/*/stat` to distinguish app/UI work from extra work on `RenderThread`.
- **iOS Simulator:** Use `xcrun simctl io <device> recordVideo <file>` and compare intervals between changed frames with a still capture. Use `sample <pid> 5` to check for per-frame work on the JS thread.
