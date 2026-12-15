import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const oxlintBin = path.join(repoRoot, "node_modules/.bin/oxlint");
const pluginPath = path.join(repoRoot, "scripts/oxlint/hoorse-plugin.mjs");

// Starting oxlint costs far more than linting a probe: the native binding and the JS plugin
// load on every start. That is 125 ms on an idle machine, about 2 s on a loaded CI runner and over
// 5 s cold, so one process per probe put every multi-probe test, and the first test of the file,
// at Bun's 5 s test deadline. The probes are registered next to their tests, then `lintProbes`
// (the last statement of this file) lints them all in one process per config before any test runs.
// Each test asserts on its own probe's diagnostics. That process starts outside the tests, so the
// test deadline covers only assertions; the timeout below only stops a hung oxlint, at six times
// the 5 s a cold start was killed at in CI.
const OXLINT_TIMEOUT_MS = 30_000;

const pluginProbes = [];
const repoConfigProbes = [];

/**
 * Registers a source to lint with one rule enabled. The probe gets its own directory, so the rule
 * and its options apply to that probe alone. `lintProbes` sets the probe's `result`.
 */
function pluginProbe(source, rule, options, filename = "probe.tsx") {
  const dir = `probe-${pluginProbes.length}`;
  const probe = { source, dir, file: path.join(dir, filename), rule, options, result: undefined };
  pluginProbes.push(probe);
  return probe;
}

/**
 * Registers a source to lint with the repository's own `.oxlintrc.json`. The probe keeps its path,
 * because the repository's globs match paths from the config's directory.
 */
function repoConfigProbe(source, file) {
  const probe = { source, file, result: undefined };
  repoConfigProbes.push(probe);
  return probe;
}

function lintOnce(config, probes) {
  if (probes.length === 0) return;
  const dir = mkdtempSync(path.join(tmpdir(), "hoorse-oxlint-"));
  try {
    writeFileSync(path.join(dir, ".oxlintrc.json"), config);
    for (const probe of probes) {
      mkdirSync(path.dirname(path.join(dir, probe.file)), { recursive: true });
      writeFileSync(path.join(dir, probe.file), probe.source);
    }
    const run = spawnSync(
      "node",
      [oxlintBin, "-c", ".oxlintrc.json", "-f", "json", ...probes.map((probe) => probe.file)],
      { cwd: dir, encoding: "utf8", timeout: OXLINT_TIMEOUT_MS },
    );
    const raw = `${run.stdout ?? ""}${run.stderr ?? ""}`;
    let report;
    try {
      report = JSON.parse(run.stdout);
    } catch {
      // Handled below with the raw output.
    }
    // A run that did not lint every probe would leave each "is allowed" test passing without a
    // check, so it fails here instead.
    if (report?.number_of_files !== probes.length) {
      throw new Error(
        `oxlint did not lint all ${probes.length} probes (status ${run.status}, signal ${run.signal}, ` +
          `${run.error ?? "no spawn error"}):\n${raw}`,
      );
    }
    for (const probe of probes) {
      const diagnostics = report.diagnostics.filter(
        (diagnostic) => diagnostic.filename === probe.file,
      );
      probe.result = {
        failed: diagnostics.some((diagnostic) => diagnostic.severity === "error"),
        output: diagnostics
          .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)
          .join("\n"),
      };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function lintProbes() {
  lintOnce(
    JSON.stringify({
      jsPlugins: [pluginPath],
      overrides: pluginProbes.map((probe) => ({
        files: [`${probe.dir}/**`],
        rules: { [probe.rule]: probe.options ? ["error", probe.options] : "error" },
      })),
    }),
    pluginProbes,
  );
  lintOnce(
    readFileSync(path.join(repoRoot, ".oxlintrc.json"), "utf8").replace(
      '"./scripts/oxlint/hoorse-plugin.mjs"',
      JSON.stringify(pluginPath),
    ),
    repoConfigProbes,
  );
}

for (const source of [
  'import { readFileSync as read } from "node:fs"; export { read };',
  'import { execSync } from "child_process"; export { execSync };',
  'import fs from "node:fs"; export const read = fs.readFileSync;',
  'import { default as fs } from "node:fs"; export const read = fs.readFileSync;',
  'import fs = require("node:fs"); export const read = fs.readFileSync;',
  'import * as fs from "fs"; export const read = fs["readFileSync"];',
  'import cp from "node:child_process"; export const run = cp.spawnSync;',
  'const { readFileSync: read } = require("node:fs"); export { read };',
  'const fs = require("fs"); export const read = fs.readFileSync;',
  'export const run = require("node:child_process").execFileSync;',
  'import fs from "node:fs"; const other = fs; export const read = other.statSync;',
  'export { readFileSync as read } from "node:fs";',
  'export const read = (await import("node:fs")).readFileSync;',
]) {
  const syncIo = pluginProbe(source, "hoorse/no-sync-io");
  test(`sync IO is reported: ${source}`, () => {
    const result = syncIo.result;
    assert.equal(result.failed, true, result.output);
    assert.match(result.output, /Synchronous Node IO/);
  });
}

const asyncIo = pluginProbe(
  'import fs from "node:fs"; import { readFile } from "node:fs/promises";\n' +
    'import type { readFileSync } from "node:fs";\n' +
    "export const read = readFile; export const asyncRead = fs.promises.readFile;\n" +
    "export function unrelated(fs: { readFileSync(): void }) { fs.readFileSync(); }\n" +
    "export type Reader = typeof readFileSync;\n",
  "hoorse/no-sync-io",
);
test("async IO, types, unrelated methods and shadowed namespaces are allowed", () => {
  const result = asyncIo.result;
  assert.equal(result.failed, false, result.output);
});

const syncIoOptions = { allow: { "server/startup.ts": ["readFileSync"] } };
const syncIoSource = 'import { readFileSync } from "node:fs"; export { readFileSync };';
const allowedSyncIo = pluginProbe(
  syncIoSource,
  "hoorse/no-sync-io",
  syncIoOptions,
  "packages/server/src/server/startup.ts",
);
const otherFileSyncIo = pluginProbe(
  syncIoSource,
  "hoorse/no-sync-io",
  syncIoOptions,
  "packages/server/src/server/session.ts",
);
const otherApiSyncIo = pluginProbe(
  'import fs from "node:fs"; export const read = fs.statSync;',
  "hoorse/no-sync-io",
  syncIoOptions,
  "packages/server/src/server/startup.ts",
);
test("sync IO exceptions allow only named APIs in the named server module", () => {
  const allowed = allowedSyncIo.result;
  assert.equal(allowed.failed, false, allowed.output);
  const otherFile = otherFileSyncIo.result;
  assert.equal(otherFile.failed, true, otherFile.output);
  assert.match(otherFile.output, /Synchronous Node IO/);
  const otherApi = otherApiSyncIo.result;
  assert.equal(otherApi.failed, true, otherApi.output);
  assert.match(otherApi.output, /Synchronous Node IO/);
});

const repoSource = 'import { existsSync } from "node:fs"; export const probe = existsSync;';
const requestPath = repoConfigProbe(repoSource, "packages/server/src/server/probe.ts");
const exemptPaths = [
  repoConfigProbe(repoSource, "packages/server/src/server/probe.test.ts"),
  repoConfigProbe(repoSource, "packages/client/src/probe.ts"),
];
test("repository config guards request paths while allowing startup APIs and test fixtures", () => {
  const request = requestPath.result;
  assert.equal(request.failed, true, request.output);
  assert.match(request.output, /Synchronous Node IO/);
  for (const exempt of exemptPaths) {
    const result = exempt.result;
    assert.equal(result.failed, false, result.output);
  }
});

const unusedException = pluginProbe(
  'import { readFile } from "node:fs/promises"; export const read = readFile;',
  "hoorse/no-sync-io",
  { allow: { "server/startup.ts": ["readFileSync"] } },
  "packages/server/src/server/startup.ts",
);
test("sync IO exceptions must be removed when a module stops using the API", () => {
  const result = unusedException.result;
  assert.equal(result.failed, true, result.output);
  assert.match(result.output, /Remove the unused sync IO exception for readFileSync/);
});

const silentSwallows = [
  pluginProbe(
    "export function f() {\n  try {\n    g();\n  } catch {}\n}\n",
    "hoorse/no-silent-catch",
  ),
  pluginProbe(
    "export function f() {\n  try {\n    g();\n  } catch (error) {\n  }\n}\n",
    "hoorse/no-silent-catch",
  ),
  pluginProbe("export const f = () => work().catch(() => {});\n", "hoorse/no-silent-catch"),
  pluginProbe("export const f = () => work().catch(() => undefined);\n", "hoorse/no-silent-catch"),
  pluginProbe("export const f = () => work().catch(function () {});\n", "hoorse/no-silent-catch"),
];
test("an empty catch and a do-nothing .catch handler are reported", () => {
  for (const probe of silentSwallows) {
    assert.equal(probe.result.failed, true, probe.source);
    assert.match(probe.result.output, /no-silent-catch/);
  }
});

const explainedSwallows = [
  pluginProbe(
    "export function f() {\n  try {\n    g();\n  } catch {\n    // The cache is optional.\n  }\n}\n",
    "hoorse/no-silent-catch",
  ),
  pluginProbe(
    "export function f() {\n  try {\n    g();\n  } catch {} // Optional.\n}\n",
    "hoorse/no-silent-catch",
  ),
  pluginProbe(
    "export const f = () =>\n  // The peer may already be gone.\n  work().catch(() => {});\n",
    "hoorse/no-silent-catch",
  ),
  pluginProbe(
    "export const f = () => work().catch(() => undefined /* Already closed. */);\n",
    "hoorse/no-silent-catch",
  ),
];
test("a swallow with a comment on its lines or the line above it is allowed", () => {
  for (const probe of explainedSwallows) {
    assert.equal(probe.result.failed, false, probe.result.output);
  }
});

const handledFailures = [
  pluginProbe("export const f = () => work().catch(() => null);\n", "hoorse/no-silent-catch"),
  pluginProbe(
    "export const f = () => work().catch((error) => report(error));\n",
    "hoorse/no-silent-catch",
  ),
  pluginProbe(
    "export function f() {\n  try {\n    g();\n  } catch (error) {\n    report(error);\n  }\n}\n",
    "hoorse/no-silent-catch",
  ),
  pluginProbe(
    "export const f = () => work().then(() => {}, () => {});\n",
    "hoorse/no-silent-catch",
  ),
];
test("a fallback value, a report and a rethrow are not swallows", () => {
  for (const probe of handledFailures) {
    assert.equal(probe.result.failed, false, probe.result.output);
  }
});

lintProbes();
