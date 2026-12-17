// `--record-times` parsing (scripts/test-headless-times.mjs). The fixture is the top of a real
// merged sweep log (stdout + stderr via `2>&1`): `ok: <file>` arrives before the file's
// `✓ <file> › …` lines and duration summary, which the old block-order parser misattributed.
//   node --test packages/app/scripts/test-headless-times.test.mjs   (run from packages/app, through rb.sh)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSweepTimes } from "./test-headless-times.mjs";

test("a merged stdout+stderr sweep log attributes each duration to the file on its ✓ lines", () => {
  const log = readFileSync(new URL("./test-headless-times.fixture.txt", import.meta.url), "utf8");
  const times = parseSweepTimes(log);
  assert.deepEqual(times, {
    "src/app/actions/registry.test.tsx": 1.5,
    "src/app/button-variants.test.tsx": 2.5,
    "src/app/core-hosts.test.ts": 1.5,
    "src/app/cross-feature.test.tsx": 2.2,
  });
});

test("cached: lines and stderr progress lines do not shift the current file or invent durations", () => {
  const log = [
    "cached: src/app/actions/registry.test.tsx green at unknown 2026-12-14T21:26:37.248Z",
    "ok: src/app/platform/form-factor.test.tsx",
    "→ waiting for another nsh using .nsh/rust/.describe.lock",
    "✓ built 3 Rust crates (327ms, 1 warning: -v shows it)",
    "✓ src/app/platform/form-factor.test.tsx › isCompact flips at 600 pt, and its readers run only on a flip (9ms)",
    "✓ 1 test: 1 passed, 0 failed (1.4s)",
    "ok: src/app/core-hosts.test.ts",
    "✓ src/app/core-hosts.test.ts › registryLoaded follows the current Core (0ms)",
    "✓ 1 test: 1 passed, 0 failed (1m 2.3s)",
    "test-headless: 2 files (1 run, 1 cached)",
  ].join("\n");
  assert.deepEqual(parseSweepTimes(log), {
    "src/app/core-hosts.test.ts": 62.3,
    "src/app/platform/form-factor.test.tsx": 1.4,
  });
});

test("NSH 0.10 capitalises the first letter of every line: names resolve against the listed files", () => {
  const log = [
    "ok: src/app/back.test.tsx",
    "✓ Src/app/back.test.tsx › Back pops the stack (12ms)",
    "✓ 1 test: 1 passed, 0 failed (7.6s)",
    "ok: App.test.tsx",
    "✓ App.test.tsx › opens the main window (895ms)",
    "✓ 1 test: 1 passed, 0 failed (3.2s)",
    "ok: native/harness/crypto.test.ts",
    "✓ Native/harness/crypto.test.ts › hashes (1ms)",
    "✓ 1 test: 1 passed, 0 failed (4s)",
  ].join("\n");
  const files = ["App.test.tsx", "native/harness/crypto.test.ts", "src/app/back.test.tsx"];
  assert.deepEqual(parseSweepTimes(log, files), {
    "App.test.tsx": 3.2,
    "native/harness/crypto.test.ts": 4,
    "src/app/back.test.tsx": 7.6,
  });
});
