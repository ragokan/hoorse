// The headless test sweep CI runs (packages/app/AGENTS.md): every *.test.ts(x) under the app
// (src/, ext/, dev/, native/harness/ and the app root), each on its own engine in its own process
// (`nsh test -j 1 <file>`) — the isolation the serial runner gave, with several files in flight
// at once: longest first, as many as the CPU has room for (test-headless-schedule.mjs), at most
// HOORSE_SWEEP_JOBS (default: the cores less two, at least four), and the files that take a moment
// each in LIGHT_LANES beside them. Each invocation's bundle build dir
// is its own, but the Rust builds in target/ are shared: see the cold builds below.
// Left out: *.device.test.* and *.screens.test.* (scripts/device-test.sh runs those on the
// simulator and emulator), the live tests (network: "live", which talk to the real daemon), and
// src/features/files/dev/file-views.reread.test.tsx: it passes, but each case takes about 20 s of
// the runner's 30 s limit on an idle Mac, so a loaded one or CI's Linux would fail it. Run it by
// hand with `nsh test -j 1 <file>`.
//
// A file that runs past HOORSE_SWEEP_TIMEOUT seconds (default 240) has its whole process
// group killed and counts as failed, so one stuck test cannot stall the sweep. A run the
// OS kills with SIGKILL (or that fails to spawn) is infrastructure, not the test: it is
// retried once and named as INFRA RETRY in the summary (test-headless-classify.mjs).
// Any other failure, a timeout included, runs once more after the rest of the sweep has finished, alone
// with nothing else in flight (test-headless-flaky.mjs): a file that passes then counts as a pass and
// is named under "FLAKY (passed on retry)" with its first error; one that fails again fails the sweep.
// More than RETRY_CAP failed files are a broken change, not flakes: the rest are not run again.
//
// HOORSE_SWEEP_CPU (default 0.8) is the busy share of the machine's CPU above which no further file
// starts, down to two in flight: the sweep shares a host with the gate's other jobs and with the
// user's apps, and a file starved of CPU fails its 30 s case timeouts.
//
// Sharding (CI): HOORSE_SWEEP_SHARD=i/n runs only shard i of n, balanced by the measured
// per-file seconds in test-headless-times.json (an unknown file counts as a long one). Regenerate
// that file from any sweep log with:
//   bun packages/app/scripts/test-headless.mjs --record-times <sweep log>
// HOORSE_SWEEP_FILES=<path> restricts the sweep to the newline-separated files in <path>.
// HOORSE_SWEEP_EXCLUDE=<prefix>[,<prefix>...] leaves out the files under those paths, before the shards are cut. GitHub's
// sweep shards leave out native/harness/: its four files run in the app check job, which builds the harness's runner once
// (docs/testing.md#ci); a shard that built it beside the app's runner on a cold target took more than 30 minutes.
//
// Result cache (scripts/test-cache.ts): a test file whose inputs are unchanged since a green run on another commit,
// worktree or host is skipped after the same key check (test closure + NSH bundle observation + globals + toolchain +
// target). --no-cache / HOORSE_SWEEP_NO_CACHE=1 forces every file to run; a red on an identical key deletes that key's
// green and appends to <cache>/flakes.log.
import { classifyAttempt } from "./test-headless-classify.mjs";
import { firstError, splitSuspects } from "./test-headless-flaky.mjs";
import { cargoTargetFor, cpuMeter, governor, longestFirst, splitLight, weigher, withoutPrefixes } from "./test-headless-schedule.mjs";
import { parseSweepTimes } from "./test-headless-times.mjs";
import { prepareAppCache, watchBundleMaps } from "../../../scripts/test-cache.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const appDir = join(scriptDir, "..");
const TIMES_FILE = join(scriptDir, "test-headless-times.json");

// Every *.test.ts(x) in the app except the device, screens and reread files, and the live tests. The
// prune keeps node_modules, target, .nsh and artifacts (which hold vendored test files) out of the walk.
function listTestFiles() {
  const listed = Bun.spawnSync(
    [
      "/bin/sh",
      "-c",
      "find . \\( -name node_modules -o -name target -o -name .nsh -o -name .git -o -name artifacts \\) -prune -o " +
        "\\( -name '*.test.ts' -o -name '*.test.tsx' \\) -print | sed 's|^\\./||' | " +
        "grep -v -E '\\.(device|screens)\\.test\\.|file-views\\.reread\\.test\\.' | sort",
    ],
    { cwd: appDir, stdout: "pipe", stderr: "inherit" },
  );
  if (listed.exitCode !== 0) process.exit(listed.exitCode);
  return listed.stdout
    .toString()
    .split("\n")
    .filter(Boolean)
    .filter((file) => !readFileSync(join(appDir, file), "utf8").includes('network: "live"'));
}

// Regenerate the shard-balance data from a sweep log (test-headless.mjs's output).
if (process.argv[2] === "--record-times") {
  const logPath = process.argv[3];
  if (!logPath) {
    console.error("usage: test-headless.mjs --record-times <sweep log>");
    process.exit(2);
  }
  const sorted = parseSweepTimes(readFileSync(logPath, "utf8"));
  writeFileSync(TIMES_FILE, JSON.stringify({ seconds: sorted }, null, 1) + "\n");
  console.log(`recorded ${Object.keys(sorted).length} files from ${basename(logPath)}`);
  process.exit(0);
}

const parseShard = (value) => {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value ?? "");
  if (!match || Number(match[1]) > Number(match[2])) {
    console.error(`HOORSE_SWEEP_SHARD must be i/n with 1 <= i <= n, not ${JSON.stringify(value)}`);
    process.exit(2);
  }
  return { index: Number(match[1]), count: Number(match[2]) };
};
const shard =
  process.env.HOORSE_SWEEP_SHARD === undefined ? null : parseShard(process.env.HOORSE_SWEEP_SHARD);
const envInt = (name, fallback) => {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    console.error(`${name} must be a positive whole number, not ${JSON.stringify(value)}`);
    process.exit(2);
  }
  return parsed;
};
const jobs = Math.min(envInt("HOORSE_SWEEP_JOBS", Math.max(4, availableParallelism() - 2)), availableParallelism());
const cpuTarget = Number(process.env.HOORSE_SWEEP_CPU ?? 0.8);
if (!(cpuTarget > 0 && cpuTarget <= 1)) {
  console.error(`HOORSE_SWEEP_CPU must be above 0 and at most 1, not ${JSON.stringify(process.env.HOORSE_SWEEP_CPU)}`);
  process.exit(2);
}
const timeoutMs = envInt("HOORSE_SWEEP_TIMEOUT", 240) * 1000;

const prepared = Bun.spawnSync(["bun", "run", "prepare:protocol"], {
  cwd: appDir,
  stdout: "inherit",
  stderr: "inherit",
});
if (prepared.exitCode !== 0) process.exit(prepared.exitCode);

let files = withoutPrefixes(listTestFiles(), process.env.HOORSE_SWEEP_EXCLUDE);
if (process.env.HOORSE_SWEEP_FILES !== undefined) {
  const listPath = process.env.HOORSE_SWEEP_FILES;
  let wanted;
  try {
    wanted = readFileSync(listPath, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (error) {
    console.error(`HOORSE_SWEEP_FILES: cannot read ${listPath}: ${error.message}`);
    process.exit(2);
  }
  const unknown = wanted.filter((file) => !files.includes(file));
  if (unknown.length) {
    console.error(`HOORSE_SWEEP_FILES: not a headless test file in this tree: ${unknown.join(", ")}`);
    process.exit(2);
  }
  const wantedSet = new Set(wanted);
  files = files.filter((file) => wantedSet.has(file));
}
const { seconds } = JSON.parse(readFileSync(TIMES_FILE, "utf8"));
if (shard) {
  const weight = weigher(seconds);
  const loads = Array(shard.count).fill(0);
  const assigned = Array.from({ length: shard.count }, () => []);
  for (const file of longestFirst(files, seconds)) {
    let k = 0;
    for (let j = 1; j < shard.count; j++) if (loads[j] < loads[k]) k = j;
    assigned[k].push(file);
    loads[k] += weight(file);
  }
  files = assigned[shard.index - 1].sort();
  console.log(
    `sweep shard: ${shard.index}/${shard.count} (${files.length} files, ${loads[shard.index - 1].toFixed(1)} s measured)`,
  );
}

const killGroup = (pid, signal) => {
  try {
    process.kill(-pid, signal);
  } catch {}
};
const running = new Set();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const proc of running) killGroup(proc.pid, "SIGKILL");
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}

// Writes go through one queue: a file's output reaches the log as one block, never
// interleaved with another file's.
let emitted = Promise.resolve();
const emit = (stream, text) => {
  emitted = emitted.then(() => new Promise((done) => stream.write(text, done)));
  return emitted;
};

const failed = [];
const infraRetries = [];
/** Failures that run again once the sweep is quiet (see the header): { index, file, reason }. */
const suspects = [];
/** Files that failed, then passed alone: [index, file, first error]. */
const flaky = [];

const repoRoot = resolve(appDir, "../..");
const noCache = process.argv.includes("--no-cache") || process.env.HOORSE_SWEEP_NO_CACHE === "1";
const cache = await prepareAppCache({
  repoRoot,
  appDir,
  target: "headless",
  sha: process.env.HOORSE_CI_SHA,
  env: process.env,
  noCache,
});
cache.sync("pull");
const lookups = new Map();
{
  const queue = [...files];
  await Promise.all(
    Array.from({ length: Math.min(jobs, files.length) }, async () => {
      while (queue.length) {
        const file = queue.shift();
        lookups.set(file, await cache.lookup(file));
      }
    }),
  );
}
const cachedEntries = [];
for (const file of files) {
  const lookup = lookups.get(file);
  if (lookup?.kind === "cached") cachedEntries.push([file, lookup.entry]);
}
for (const [file, entry] of cachedEntries)
  await emit(process.stdout, `cached: ${file} green at ${entry.sha} ${entry.at}\n`);
const ranCount = files.length - cachedEntries.length;

// Files that open a full app (the session, the palette, the browser shell): under parallel
// load on a busy machine their cases can exceed the runner's 30 s limit. They run one at a
// time, in a lane of their own beside the batch (verified 2026-12-13 at 4 jobs: the session three
// failed in parallel and pass alone; the palette two hit the 30 s limit on a cold parallel sweep).
// web.test.tsx is the same shape on the web platform: its first case is the file's only one
// that builds the app's 2.2 MB bundle and compiles its bytecode (the "bundled" line covers
// the bundling only), inside the test's 30 s limit. In the batch-2b gate (12ffab4dba) it
// reported 42.4 s while three sibling runs rebuilt the shared runner in the same window
// (41.5-42.2 s each); alone it takes 300-450 ms, warm or on a cold mirror.
const SERIAL = new Set([
  "src/features/session/dev/mobile.test.tsx",
  "src/features/session/dev/session.composer.test.tsx",
  "src/features/session/dev/session.drop.test.tsx",
  "src/features/palette/dev/integrated.test.tsx",
  "src/app/web.test.tsx",
  // native/harness is its own NSH app (its own .nsh/rust workspace and describe lock): running
  // its four files at once in the batch made three of them wait on the lock past the watchdog.
  "native/harness/crypto.test.ts",
  "native/harness/device.test.ts",
  "native/harness/fake.test.ts",
  "native/harness/secure-store.test.ts",
]);
async function attempt(file, limitMs = timeoutMs) {
  let proc;
  try {
    const target = cargoTargetFor(file);
    proc = Bun.spawn(["nsh", "test", "-j", "1", file], {
      cwd: appDir,
      env: target ? { ...process.env, CARGO_TARGET_DIR: target } : process.env,
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
  } catch (error) {
    return {
      code: 127,
      timedOut: false,
      infra: `spawn failed (${String(error).split("\n")[0]})`,
      stdout: "",
      stderr: `${error}\n`,
      pid: 0,
      maps: null,
    };
  }
  running.add(proc);
  const bundleMaps = watchBundleMaps(appDir, repoRoot, proc.pid);
  let timedOut = false;
  let forceKill;
  const kill = setTimeout(() => {
    timedOut = true;
    killGroup(proc.pid, "SIGTERM");
    forceKill = setTimeout(() => killGroup(proc.pid, "SIGKILL"), 5000);
  }, limitMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(kill);
  clearTimeout(forceKill);
  running.delete(proc);
  // Infrastructure, not the test (test-headless-classify.mjs): a SIGKILL, or the
  // child's exit logged next to NSH's "Broken pipe" line when its runner died.
  const { infra, exitNote } = classifyAttempt({
    code,
    timedOut,
    signalCode: proc.signalCode,
    stdout,
    stderr,
  });
  const logged =
    stderr + (exitNote ? `${stderr && !stderr.endsWith("\n") ? "\n" : ""}sweep: ${exitNote}\n` : "");
  const maps = bundleMaps.stop();
  return { code, timedOut, infra, limitMs, stdout, stderr: logged, pid: proc.pid, maps };
}

function red(file, lookup, stdout, stderr) {
  cache.red(file, lookup?.state ?? { file }, { stdout, stderr });
}

/** Whether the file passed. A failure is held for a second run alone unless this is that run (`final`). */
async function runFile(index, file, limitMs = timeoutMs, final = false) {
  const lookup = lookups.get(file);
  for (let tries = 1; ; tries++) {
    const started = performance.now();
    const { code, timedOut, infra, stdout, stderr, pid, maps } = await attempt(file, limitMs);
    const ms = Math.round(performance.now() - started);
    if (stderr) await emit(process.stderr, stderr);
    const verdict = timedOut
      ? `FAILED: ${file} (timed out after ${limitMs / 1000}s; killed)\n`
      : code === 0
        ? `ok: ${file}\n`
        : "";
    await emit(
      process.stdout,
      timedOut ? "" : stdout + (stdout && !stdout.endsWith("\n") ? "\n" : "") + verdict,
    );
    if (!final && !infra && (timedOut || code !== 0)) {
      const reason = firstError(`${stdout}\n${stderr}`, timedOut, limitMs);
      suspects.push({ index, file, reason, limitMs });
      await emit(process.stderr, `RETRY ${file} alone after the sweep: ${reason}\n`);
      return false;
    }
    if (timedOut) {
      // The file's output so far, under the FAILED line: what it flushed before the kill.
      failed.push([index, file]);
      red(file, lookup, stdout, stderr);
      await emit(process.stdout, verdict);
      const tail = stdout.split("\n").slice(-40).join("\n");
      await emit(
        process.stdout,
        tail ? `--- last output before the kill:\n${tail}${tail.endsWith("\n") ? "" : "\n"}` : "(no output captured)\n",
      );
      return false;
    }
    if (code === 0) {
      await cache.green(file, lookup?.state ?? { file }, { pid, stdout, stderr, ms, maps });
      return true;
    }
    if (tries === 2 || !infra) {
      failed.push([index, file]);
      red(file, lookup, stdout, stderr);
      await emit(process.stderr, `FAILED: ${file}\n`);
      return false;
    }
    // Infrastructure, retried at once. Any other failure was held for the end of the sweep above.
    infraRetries.push([index, file, infra]);
    await emit(process.stderr, `INFRA RETRY ${file}: ${infra}\n`);
  }
}

const indexed = files.map((file, i) => [i, file]).filter(([, file]) => lookups.get(file)?.kind !== "cached");
// The app's headless runner is built once, by WARM_UP alone, before any other file of the app starts (the light ones use it
// too). Files that start while it is missing or being built each build it again, one after another behind cargo's lock, and
// so does every file that starts meanwhile: 13 builds of 5 s on a 14-core Mac, and no end to builds of 47 s on a slower one.
// native/harness is an NSH app of its own with its own workspace, so its lane doesn't wait. The limit is generous (at least 30 min): on a cold, loaded machine without a build
// cache the builds alone can pass the per-file watchdog, which is meant for hung tests.
const COLD_MS = Math.max(timeoutMs, 30 * 60 * 1000);
/** A file of under a second whose app imports every native crate. Its result here does not count: it runs again in its turn. */
const WARM_UP = "src/app/back.test.tsx";
const harness = indexed.filter(([, file]) => file.startsWith("native/harness/"));
const serial = indexed.filter(([, file]) => SERIAL.has(file) && !file.startsWith("native/harness/"));
const entryOf = new Map(indexed.map((entry) => [entry[1], entry]));
const { light, heavy } = splitLight(
  indexed.filter(([, file]) => !SERIAL.has(file) && !file.startsWith("native/harness/")).map(([, file]) => file),
  seconds,
);
const batch = longestFirst(heavy, seconds).map((file) => entryOf.get(file));
const LIGHT_LANES = Math.max(1, Math.floor(jobs / 3));

/** One file after another, taken off `entries`: lanes that share a list share its work. */
async function lane(entries, firstLimitMs = timeoutMs) {
  for (let n = 0; entries.length; n++) {
    const [index, file] = entries.shift();
    await runFile(index, file, n === 0 ? firstLimitMs : timeoutMs);
  }
}

/** The batch: as many files at once as the CPU has room for, longest first, at most `jobs`. */
async function governed(entries) {
  const meter = cpuMeter();
  const gate = governor({ cap: jobs, target: cpuTarget, floor: Math.min(2, jobs), busy: meter.busy });
  let next = 0;
  let inFlight = 0;
  let failure;
  let tick;
  await new Promise((done, fail) => {
    const pump = () => {
      meter.sample();
      while (!failure && next < entries.length && gate.mayStart(inFlight)) {
        const [index, file] = entries[next++];
        inFlight++;
        runFile(index, file).then(
          () => {
            inFlight--;
            pump();
          },
          (error) => {
            failure = error;
            fail(error);
          },
        );
      }
      if (next >= entries.length && inFlight === 0) {
        clearInterval(tick);
        done();
      }
    };
    tick = setInterval(pump, 250);
    pump();
  }).finally(() => clearInterval(tick));
}

const lights = light.map((file) => entryOf.get(file));
async function appFiles() {
  if (serial.length + batch.length + lights.length > 1) await attempt(WARM_UP, COLD_MS);
  await Promise.all([lane(serial), governed(batch), ...Array.from({ length: LIGHT_LANES }, () => lane(lights))]);
}
await Promise.all([lane(harness, COLD_MS), appFiles()]);

// The failures run again one at a time, with the machine to themselves.
{
  const { again, failed: unretried } = splitSuspects(suspects);
  for (const { index, file, reason, limitMs } of again) {
    if (await runFile(index, file, limitMs, true)) {
      flaky.push([index, file, reason]);
      await emit(process.stderr, `PASSED ON RETRY ${file}\n`);
    }
  }
  for (const { index, file } of unretried) {
    failed.push([index, file]);
    red(file, lookups.get(file), "", "");
    await emit(process.stderr, `FAILED: ${file} (not run again: more than the retry cap failed)\n`);
  }
}

failed.sort((a, b) => a[0] - b[0]);
const names = failed.map(([, file]) => file).join(" ");
await emit(
  process.stdout,
  `test-headless: ${files.length} files (${ranCount} run, ${cachedEntries.length} cached)${names ? `; failed: ${names}` : ""}\n`,
);
infraRetries.sort((x, y) => x[0] - y[0]);
for (const [, file, reason] of infraRetries)
  await emit(process.stdout, `INFRA RETRY ${file}: ${reason}\n`);
flaky.sort((x, y) => x[0] - y[0]);
for (const [, file, reason] of flaky)
  await emit(process.stdout, `FLAKY (passed on retry): ${file}: ${reason}\n`);
cache.sync("push");
if (process.env.HOORSE_SWEEP_REPORT) {
  const report = {
    files: files.length,
    ran: ranCount,
    cached: cachedEntries.map(([file, entry]) => ({ file, sha: entry.sha, at: entry.at })),
    failed: failed.map(([, file]) => file),
    infraRetries: infraRetries.map(([, file, reason]) => ({ file, reason })),
    flaky: flaky.map(([, file, reason]) => ({ file, reason })),
    uncacheable: files.filter((file) => lookups.get(file)?.kind === "uncacheable"),
  };
  await Bun.write(process.env.HOORSE_SWEEP_REPORT, JSON.stringify(report));
}
if (names) process.exitCode = 1;
