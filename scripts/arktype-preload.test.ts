import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "arktype-preload-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A compiled Bun executable reads the bunfig.toml of the directory it starts in, so OpenCode,
// cc-proxy or Hoorse's own binary started in packages/server or packages/cli meets their preload.
// Under concurrent load the 89 MB build stalled up to 88 s (measured), so this budget is 180 s.
test("a compiled executable started beside a preloading bunfig runs without the precompiler", async () => {
  const entry = join(dir, "entry.ts");
  writeFileSync(
    entry,
    'console.log(String(Symbol.for("hoorse.arktype-precompile") in globalThis));\n',
  );
  const outfile = join(dir, "probe");
  const build = await Bun.build({ entrypoints: [entry], compile: { outfile } });
  expect(build.success).toBe(true);
  for (const pkg of ["server", "cli"]) {
    const run = Bun.spawnSync([outfile], { cwd: join(root, "packages", pkg), stderr: "pipe" });
    expect({ pkg, stderr: run.stderr.toString(), stdout: run.stdout.toString().trim() }).toEqual({
      pkg,
      stderr: "",
      stdout: "false",
    });
  }
}, 180_000);

// Bun's runtime plugins can't hand a module back as CommonJS, so one the precompiler leaves alone
// would load as an empty module: a test's fixture written as a .cjs file, like the process-tree
// fixture, would exit at once without running.
test("the preload leaves a CommonJS file to run, in this checkout or outside it", () => {
  const source =
    'const { join } = require("node:path");\nconsole.log(join("ran", typeof __filename));\n';
  const outside = join(dir, "fixture.cjs");
  writeFileSync(outside, source);
  const preload = join(import.meta.dir, "arktype-preload.ts");
  for (const cwd of [dir, join(root, "packages", "server")]) {
    const run = Bun.spawnSync([process.execPath, "--preload", preload, outside], {
      cwd,
      stderr: "pipe",
    });
    expect({ cwd, stdout: run.stdout.toString().trim(), stderr: run.stderr.toString() }).toEqual({
      cwd,
      stdout: "ran/string",
      stderr: "",
    });
  }
});

// A test or a script may start Hoorse's source from any directory, like a temporary one with no
// ark.json: the precompiler still reads the checkout's settings.
test("Hoorse's source runs under the preload from a directory outside the checkout", () => {
  const cli = join(root, "packages", "cli", "src", "index.ts");
  const preload = join(import.meta.dir, "arktype-preload.ts");
  const run = Bun.spawnSync([process.execPath, "--preload", preload, cli, "--version"], {
    cwd: dir,
    stderr: "pipe",
  });
  expect({ exitCode: run.exitCode, stderr: run.stderr.toString() }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  expect(run.stdout.toString().trim()).toMatch(/^\d+\.\d+\.\d+/);
}, 30_000);

// A CommonJS .js file in this checkout keeps its exports.
test("the preload leaves this checkout's CommonJS .js files to Bun", () => {
  // node_modules, which knip never globs: its two passes over scripts/ can catch the fixture.
  const fixture = mkdtempSync(join(root, "node_modules", ".arktype-preload-"));
  try {
    const hook = join(fixture, "hook.js");
    writeFileSync(hook, "module.exports = { archiveSourceMaps: () => {} };\n");
    const preload = join(import.meta.dir, "arktype-preload.ts");
    const run = Bun.spawnSync(
      [
        process.execPath,
        "--preload",
        preload,
        "-e",
        `console.log(typeof (await import(${JSON.stringify(hook)})).archiveSourceMaps)`,
      ],
      { cwd: join(root, "packages", "server"), stderr: "pipe" },
    );
    expect({ stdout: run.stdout.toString().trim(), stderr: run.stderr.toString() }).toEqual({
      stdout: "function",
      stderr: "",
    });
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
