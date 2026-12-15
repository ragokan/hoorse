// The sweep runner's attempt classification (scripts/test-headless-classify.mjs).
//   node --test scripts/test-headless-classify.test.mjs   (run from packages/app, through rb.sh)
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAttempt } from "./test-headless-classify.mjs";

const run = (over) =>
  classifyAttempt({ code: 1, timedOut: false, signalCode: null, stdout: "", stderr: "", ...over });
const pipe = "error answer the runner: Broken pipe (os error 32)\n";

// Real fa13dbd streams: NSH writes the test lines, the summary and the Broken-pipe error to stderr,
// leaving stdout empty (ci-speed-NOTES.md: "NSH writes test output to stderr"; the sweep logs merge both).
// Copied from ~/.local/state/hoorse-091/robust/sweep-955a60494f.log lines 2696-2702.
const ALL_PASS_STDERR =
  [
    "✓ src/features/composer/dev/mobile.test.tsx › Android file picker enforces the budget left after a previous attachment (2.4s)",
    "✓ src/features/composer/dev/mobile.test.tsx › iPad Split View accepts a pasted image and Android requests a compatible photo (3.1s)",
    "✓ src/features/composer/dev/mobile.test.tsx › Paste image is offered on iOS but hidden on Android where the clipboard reader is unavailable (2.0s)",
    "✓ src/features/composer/dev/mobile.test.tsx › Android: Open on a Code Mode script's row shows its code in a bottom sheet; back closes it (1.2s)",
    "✓ bundled dev/MobileFixtureApp.tsx (4676888 B in 273.1 ms)",
    "✓ 22 tests: 22 passed, 0 failed (1m 26s)",
    "error answer the runner: Broken pipe (os error 32)",
  ].join("\n") + "\n";

// Copied from ~/.local/state/hoorse-091/warmup-realcold.log lines 3157-3160 (the cursor.test.tsx attempt).
const ZERO_TESTS_STDERR =
  [
    "✓ built 3 Rust crates (948ms, 1 warning: -v shows it)",
    "✓ built the headless runner of 3 crates (2.3s, 1 warning: -v shows it)",
    "✓ bundled src/features/palette/dev/Entry.tsx (4057468 B in 862.2 ms)",
    "✓ 0 tests: 0 passed, 0 failed (48.3s)",
    "error answer the runner: Broken pipe (os error 32)",
  ].join("\n") + "\n";

// Copied from ~/.local/state/hoorse-091/phone-density/red-b-tests.log lines 127-135.
const MIXED_FAILURE_STDERR =
  [
    "✓ src/features/composer/dev/mobile.test.tsx › Android: a track sheet with more rows than its 80 % cap scrolls to its last row (1.8s)",
    "warn the picked second.bin is not read: larger than 1048576 bytes",
    "✓ src/features/composer/dev/mobile.test.tsx › Android file picker enforces the budget left after a previous attachment (2.4s)",
    "✓ src/features/composer/dev/mobile.test.tsx › iPad Split View accepts a pasted image and Android requests a compatible photo (3.2s)",
    "✓ src/features/composer/dev/mobile.test.tsx › Paste image is offered on iOS but hidden on Android where the clipboard reader is unavailable (2.1s)",
    "✓ src/features/composer/dev/mobile.test.tsx › Android: Open on a Code Mode script's row shows its code in a bottom sheet; back closes it (1.2s)",
    "✓ bundled dev/MobileFixtureApp.tsx (4676292 B in 269.3 ms)",
    "error 22 tests: 17 passed, 5 failed (1m 8s)",
    "error answer the runner: Broken pipe (os error 32)",
  ].join("\n") + "\n";

// Copied from ~/.local/state/hoorse-091/composer-d4/red-3-min-height.log lines 121-129 (a failed run).
const FAILED_MARKER_AND_SUMMARY_STDERR =
  [
    "✗ src/features/composer/dev/mobile.test.tsx › iPad Split View accepts a pasted image and Android requests a compatible photo (1.2s)",
    "    expected 36 to be 48",
    "✓ src/features/composer/dev/mobile.test.tsx › Android: Open on a Code Mode script's row shows its code in a bottom sheet; back closes it (1.3s)",
    "✓ bundled dev/MobileFixtureApp.tsx (4655461 B in 497.1 ms)",
    "error 18 tests: 6 passed, 12 failed (1m 5s)",
    "error answer the runner: Broken pipe (os error 32)",
  ].join("\n") + "\n";

test("a runner NSH reports killed by SIGKILL is infrastructure", () => {
  const { infra, exitNote } = run({
    stderr: "error the headless runner x-test exited with signal: 9 (SIGKILL)\n",
  });
  assert.equal(infra, "runner exited with signal: 9 (SIGKILL)");
  assert.equal(exitNote, null);
});

test("a runner that crashed (other signals) is a real failure", () => {
  for (const [n, name] of [[6, "SIGABRT"], [11, "SIGSEGV"]]) {
    const { infra } = run({ stderr: `error the headless runner x-test exited with signal: ${n} (${name})\n` });
    assert.equal(infra, null, name);
  }
});

test("the nsh process killed by SIGKILL is infrastructure; by another signal is not", () => {
  assert.equal(run({ code: 137, signalCode: "SIGKILL" }).infra, "killed by signal SIGKILL");
  assert.equal(run({ signalCode: "SIGTERM" }).infra, null);
  assert.equal(run({ signalCode: "SIGSEGV" }).infra, null);
});

test("a Broken pipe logs the child's exit, and retries only on SIGKILL", () => {
  const plain = run({ stderr: pipe });
  assert.equal(plain.infra, null);
  assert.equal(plain.exitNote, "nsh exit code=1 signal=none");
  const killed = run({ code: 137, signalCode: "SIGKILL", stderr: pipe });
  assert.equal(killed.infra, "killed by signal SIGKILL");
  assert.equal(killed.exitNote, "nsh exit code=137 signal=SIGKILL");
});

test("Broken pipe after a real all-passed stderr summary (stdout empty) is infrastructure", () => {
  const { infra, exitNote } = run({ stdout: "", stderr: ALL_PASS_STDERR });
  assert.equal(infra, "nsh lost the runner pipe after all tests passed");
  assert.equal(exitNote, "nsh exit code=1 signal=none");
});

test("a clean all-passed summary on stdout before the Broken pipe still qualifies", () => {
  const passed = run({ stdout: "✓ 22 tests: 22 passed, 0 failed (1m 26s)\n", stderr: pipe });
  assert.equal(passed.infra, "nsh lost the runner pipe after all tests passed");
  assert.equal(passed.exitNote, "nsh exit code=1 signal=none");
});

test("real zero-tests summary with Broken pipe stays a failure", () => {
  const { infra, exitNote } = run({ stdout: "", stderr: ZERO_TESTS_STDERR });
  assert.equal(infra, null);
  assert.equal(exitNote, "nsh exit code=1 signal=none");
});

test("real mixed failed stderr summary with Broken pipe stays a failure", () => {
  assert.equal(run({ stdout: "", stderr: MIXED_FAILURE_STDERR }).infra, null);
  assert.equal(run({ stdout: "", stderr: FAILED_MARKER_AND_SUMMARY_STDERR }).infra, null);
});

test("a Broken pipe before the summary, or a declared/passed mismatch, stays a failure", () => {
  // Summary after Broken pipe.
  const before = run({
    stdout: "",
    stderr: pipe + "✓ 22 tests: 22 passed, 0 failed (1m 26s)\n",
  });
  assert.equal(before.infra, null);
  // Synthetic count mismatch in the real stderr stream shape.
  const mismatch = run({
    stdout: "",
    stderr: ALL_PASS_STDERR.replace("✓ 22 tests: 22 passed, 0 failed (1m 26s)", "✓ 22 tests: 21 passed, 0 failed (1m 26s)"),
  });
  assert.equal(mismatch.infra, null);
  // Skipped tests do not add up to the declared count.
  const skipped = run({
    stdout: "",
    stderr: "✓ 9 tests: 1 passed, 0 failed, 8 skipped (2.2s)\n" + pipe,
  });
  assert.equal(skipped.infra, null);
  // More than one complete summary.
  const twice = run({
    stdout: "",
    stderr: "✓ 1 test: 1 passed, 0 failed (0.1s)\n✓ 22 tests: 22 passed, 0 failed (1m 26s)\n" + pipe,
  });
  assert.equal(twice.infra, null);
  // A failure marker next to an all-passed-looking summary.
  const marked = run({
    stdout: "",
    stderr: "✗ x.test.ts › it (3ms)\n✓ 1 test: 1 passed, 0 failed (1s)\n" + pipe,
  });
  assert.equal(marked.infra, null);
  // No Broken pipe: a non-zero exit with a passing summary is still the test's own failure.
  const noPipe = run({
    stdout: "",
    stderr: ALL_PASS_STDERR.replace("error answer the runner: Broken pipe (os error 32)\n", ""),
  });
  assert.equal(noPipe.infra, null);
});

test("a crash signal next to an all-passed summary and Broken pipe stays a failure", () => {
  const runnerSegv = run({
    stdout: "",
    stderr: ALL_PASS_STDERR.replace(
      "error answer the runner: Broken pipe (os error 32)\n",
      "error the headless runner x-test exited with signal: 11 (SIGSEGV)\nerror answer the runner: Broken pipe (os error 32)\n",
    ),
  });
  assert.equal(runnerSegv.infra, null);
  const processSegv = run({ stdout: "", stderr: ALL_PASS_STDERR, signalCode: "SIGSEGV" });
  assert.equal(processSegv.infra, null);
});

test("synthetic stdout summaries the old check accepted stay failures", () => {
  // The pre-fix check looked only for a matching ✓ line in stdout and accepted these; the new check
  // rejects a declared/passed mismatch, zero tests, mixed failure summaries, a second summary, and crash signals.
  const cases = [
    ["declared mismatch", "✓ 22 tests: 21 passed, 0 failed (1m 26s)\n", pipe, null],
    ["zero tests", "✓ 0 tests: 0 passed, 0 failed (38.1s)\n", pipe, null],
    ["failed summary", "error 18 tests: 17 passed, 1 failed (1m 24s)\n", pipe, null],
    ["✗ marker", "✗ x.test.ts › it (3ms)\n✓ 1 tests: 0 passed, 0 failed (1s)\n", pipe, null],
    ["mixed summaries", "✓ 22 tests: 22 passed, 0 failed (1m 26s)\nerror 1 tests: 0 passed, 1 failed (0.1s)\n", pipe, null],
    ["two clean summaries", "✓ 1 test: 1 passed, 0 failed (0.1s)\n✓ 22 tests: 22 passed, 0 failed (1m 26s)\n", pipe, null],
    ["runner SIGSEGV", "✓ 22 tests: 22 passed, 0 failed (1m 26s)\n", "error the headless runner x-test exited with signal: 11 (SIGSEGV)\n" + pipe, null],
    ["process SIGSEGV", "✓ 22 tests: 22 passed, 0 failed (1m 26s)\n", pipe, "SIGSEGV"],
  ];
  for (const [name, stdout, stderr, signalCode] of cases) {
    assert.equal(run({ stdout, stderr, signalCode }).infra, null, name);
  }
});

test("a watchdog timeout is never infrastructure, whatever the output says", () => {
  const { infra } = run({
    timedOut: true,
    signalCode: "SIGKILL",
    stderr: "error the headless runner x-test exited with signal: 9 (SIGKILL)\n",
  });
  assert.equal(infra, null);
});

test("a test runner missing after a parallel relink is infrastructure, narrowly", () => {
  const dir = "/Volumes/buildcache/mirror/packages/app/target/debug/nsh-app-hoorse-crypto-7380375f";
  const { infra } = run({
    stderr: `✓ built 3 Rust crates (315ms)\nerror no ${dir}-test: No such file or directory (os error 2)\n`,
  });
  assert.equal(infra, "test runner missing (parallel build race)");
  // Narrow: other binaries (the describe program is locked by NSH since #5951), other profiles and other errors stay real failures.
  for (const bad of [
    `error no ${dir}-describe: No such file or directory (os error 2)\n`,
    `error no ${dir}-host: No such file or directory (os error 2)\n`,
    `error no ${dir.replace("target/debug", "target/release")}-test: No such file or directory (os error 2)\n`,
    `error no ${dir}-test: Permission denied (os error 13)\n`,
  ])
    assert.equal(run({ stderr: bad }).infra, null, bad);
});

test("an assertion failure (non-zero exit, no signals) is a real failure", () => {
  const { infra, exitNote } = run({
    stdout: "✗ x.test.ts › it holds (3ms)\n✗ 1 test: 0 passed, 1 failed (0.0s)\n",
  });
  assert.equal(infra, null);
  assert.equal(exitNote, null);
});
