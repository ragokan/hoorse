// How the headless sweep (test-headless.mjs) schedules its files: the light ones in lanes of their own, the others
// longest first, and as many at a time as the machine's CPU has room for, never more than the cap.
//
// A sweep file is mostly waiting: on a quiet 14-core Mac four files at a time used 1.1 cores
// (ba5306a5 gate: 540 CPU-seconds in 491 s). The width therefore follows the CPU, not a constant:
// a file starts only while the machine is under `target` busy, which also keeps the sweep from
// starving the 30 s case timeouts when other jobs of the gate hold the cores.
import { cpus } from "node:os";
import { join } from "node:path";

/**
 * The seconds each file is expected to take. One with no measurement weighs as much as the longest tenth: a new file may
 * be a long one, and a long file that starts last is the whole sweep's tail.
 */
export function weigher(seconds) {
  const known = Object.values(seconds)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const unmeasured = known.length ? known[Math.floor(known.length * 0.9)] : 5;
  return (file) => (Number.isFinite(seconds[file]) ? seconds[file] : unmeasured);
}

/** `files` longest first (LPT): the shortest are left for the end, so no long file starts after the others have finished. */
export function longestFirst(files, seconds) {
  const weight = weigher(seconds);
  return [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The files of at most `limit` seconds, and the rest. The governor starts one file per `rampMs`, which is right for a file
 * that runs for half a minute and ruinous for 300 that take a tenth of a second: those go through a few plain lanes.
 */
export function splitLight(files, seconds, limit = 3) {
  const weight = weigher(seconds);
  return { light: files.filter((file) => weight(file) <= limit), heavy: files.filter((file) => weight(file) > limit) };
}

/**
 * `files` without those under a path prefix in `spec` (HOORSE_SWEEP_EXCLUDE: prefixes, comma-separated).
 */
export function withoutPrefixes(files, spec = "") {
  const prefixes = spec
    .split(",")
    .map((prefix) => prefix.trim())
    .filter(Boolean);
  return files.filter((file) => !prefixes.some((prefix) => file.startsWith(prefix)));
}

/**
 * The fraction of CPU time spent busy over the last `windowMs`, from the kernel's per-core counters
 * (`read` is os.cpus). Call sample() regularly; busy() is 0 until it has two samples.
 */
export function cpuMeter({ read = cpus, windowMs = 2000, now = () => performance.now() } = {}) {
  const samples = [];
  return {
    sample() {
      let idle = 0;
      let total = 0;
      for (const { times } of read()) {
        idle += times.idle;
        total += times.user + times.nice + times.sys + times.idle + times.irq;
      }
      const at = now();
      samples.push({ at, idle, total });
      while (samples.length > 2 && at - samples[1].at >= windowMs) samples.shift();
    },
    busy() {
      if (samples.length < 2) return 0;
      const [first, last] = [samples[0], samples.at(-1)];
      const total = last.total - first.total;
      return total > 0 ? 1 - (last.idle - first.idle) / total : 0;
    },
  };
}

/**
 * Whether another file may start with `running` in flight. Up to `floor` files always run, so a busy
 * machine slows the sweep without stopping it. Above the floor a file starts only while the CPU is
 * under `target` busy and `rampMs` after the last start, so the files that just started have shown
 * their CPU before the next one counts it.
 */
export function governor({ cap, target = 0.8, floor = 2, rampMs = 400, busy, now = () => performance.now() }) {
  let lastStart = -Infinity;
  return {
    mayStart(running) {
      if (running >= cap) return false;
      const at = now();
      if (running >= Math.min(floor, cap) && (at - lastStart < rampMs || busy() >= target)) return false;
      lastStart = at;
      return true;
    },
  };
}

/**
 * The cargo target a sweep file builds in. native/harness is an NSH app of its own, and in the app's
 * target the two rebuild each other's crates; its own subdirectory keeps both warm.
 */
export function cargoTargetFor(file, env = process.env) {
  const base = env.CARGO_TARGET_DIR;
  return base && file.startsWith("native/harness/") ? join(base, "harness") : base;
}
