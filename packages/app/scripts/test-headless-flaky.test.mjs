import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { firstError, splitSuspects } from "./test-headless-flaky.mjs";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");

test("a failed attempt is named by its first cause line", () => {
  const output = [
    "src/app/workspace.test.tsx:",
    "\x1b[31m✗\x1b[0m sheet and column hand off the selection",
    "    no pressable view matches `id:sidebar-session-row-ses_fx_idle`",
    "error: 1 test failed",
  ].join("\n");
  assert.equal(firstError(output), "✗ sheet and column hand off the selection");
  assert.equal(firstError("plain line\nlast line"), "last line");
  assert.equal(firstError(""), "no output");
  assert.equal(firstError("x", true, 240_000), "timed out after 240s");
  assert.equal(firstError(`error: ${"a".repeat(300)}`).length, 200);
});

test("only the first failures run again, in sweep order", () => {
  const suspects = [5, 1, 3, 2].map((index) => ({ index, file: `f${index}` }));
  const { again, failed } = splitSuspects(suspects, 3);
  assert.deepEqual(again.map((s) => s.file), ["f1", "f2", "f3"]);
  assert.deepEqual(failed.map((s) => s.file), ["f5"]);
});

test("a failed file runs again alone: a flake passes and is named, a broken file still fails the sweep", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-flaky-"));
  try {
    // A stand-in `nsh test -j 1 <file>`: the first file fails once, the second always, the third never.
    const [steady, flaky, broken] = readdirSync(join(appDir, "src/core"), { recursive: true })
      .filter((name) => /\.test\.tsx?$/.test(name) && !/\.(device|screens)\.test\./.test(name))
      // The sweep leaves live tests out (test-headless.mjs listTestFiles), so the stand-in must be one it runs.
      .filter((name) => !readFileSync(join(appDir, "src/core", name), "utf8").includes('network: "live"'))
      .slice(0, 3)
      .map((name) => `src/core/${name}`);
    mkdirSync(join(dir, "bin"));
    writeFileSync(
      join(dir, "bin/nsh"),
      `#!/bin/sh
case "$4" in
  ${flaky}) [ -f "${dir}/seen" ] || { touch "${dir}/seen"; echo "✗ a flaky case"; exit 1; };;
  ${broken}) echo "✗ a broken case"; exit 1;;
esac
echo "✓ 1 tests: 1 passed, 0 failed"
`,
    );
    chmodSync(join(dir, "bin/nsh"), 0o755);
    writeFileSync(join(dir, "files.txt"), [steady, flaky, broken].join("\n"));
    const run = spawnSync("bun", [join(appDir, "scripts/test-headless.mjs")], {
      cwd: appDir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        HOORSE_SWEEP_FILES: join(dir, "files.txt"),
        HOORSE_SWEEP_NO_CACHE: "1",
        HOORSE_SWEEP_JOBS: "2",
      },
    });
    const log = run.stdout + run.stderr;
    assert.match(log, new RegExp(`FLAKY \\(passed on retry\\): ${flaky}: ✗ a flaky case`));
    assert.match(log, new RegExp(`failed: ${broken}\\n`));
    assert.doesNotMatch(log, new RegExp(`failed: .*${flaky}`));
    assert.equal(run.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
