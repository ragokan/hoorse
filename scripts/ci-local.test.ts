import { afterAll, describe, expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import {
  JOBS,
  PLUGIN,
  SERVER_UNRUN,
  bunRetry,
  cargoTargetKey,
  nshCheckStep,
  commitEntries,
  cpuSlots,
  gateJob,
  inputKey,
  install,
  isDocsOnly,
  jobEnv,
  keyer,
  planGate,
  keySuffix,
  pruneCargoTargets,
  pruneShared,
  recordRunInputs,
  reserveRunDirectory,
  retry,
  runJob,
  unitKey,
  TOOL_DIRS,
  verdict,
} from "./ci-local";
import { killGroups, runGroup, track } from "../test-utils/process-groups";
import { junitCauses, junitFailures, junitPasses } from "./test-reports";
import { output as commandOutput } from "./heavy-slots";
import { readStage, recordStage, stageKey } from "./test-cache";
import { removeAfter } from "../test-utils/remove-after";

type JobRunLike = Parameters<typeof gateJob>[0];
type ActiveRunLike = Parameters<typeof runJob>[0];

/** A run with the directories a test sets: what JobRun and runJob read of it, and nothing more. */
function fakeRun(overrides: Partial<ActiveRunLike> = {}): ActiveRunLike {
  return {
    sha: "",
    common: "",
    runId: "",
    record: "",
    out: "",
    tree: "",
    opencode: {},
    ...overrides,
  };
}

/** A job run that does nothing and passes: a test overrides what the code under test reads or calls. */
function fakeJobRun(overrides: Partial<JobRunLike> = {}): JobRunLike {
  return {
    job: { name: "fake", inputs: "code", steps: [] },
    tmp: "",
    run: fakeRun(),
    registry: "",
    prior: {},
    since: undefined,
    failed: [],
    flaky: [],
    later: [],
    outcome: {},
    cpu: 0,
    stopped: "",
    current: "setup",
    guards: new Set(),
    log: -1,
    env: {},
    write: () => true,
    flake: () => {},
    stop: () => {},
    task: async () => true,
    step: async () => true,
    ...overrides,
  };
}

test("same-second CI runs keep separate IDs and bind their inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "hoorse-ci-inputs-"));
  using _removal = removeAfter(root);
  const sha = "a".repeat(40);
  const state = join(root, sha);
  const now = new Date("2026-11-28T04:00:01.000Z");
  const [current, next] = [reserveRunDirectory(state, now), reserveRunDirectory(state, now)];
  const [currentId, nextId] = [basename(current), basename(next)];
  expect(currentId).toMatch(/^20261128T040001000Z-\d+-[0-9a-f]{16}$/);
  expect(currentId).not.toBe(nextId);
  recordRunInputs(current, sha);
  const record = (out: string) => JSON.parse(readFileSync(join(out, "inputs.json"), "utf8"));
  expect(record(current)).toEqual({ sha, runId: currentId });
  recordRunInputs(next, sha);
  expect(record(next)).toEqual({ sha, runId: nextId });
  // A record is written once.
  expect(() => recordRunInputs(current, sha)).toThrow();
});

test("--jobs lists every job", () => {
  const listed = Bun.spawnSync([
    process.execPath,
    join(import.meta.dirname, "ci-local.ts"),
    "--jobs",
  ]);
  expect(listed.stdout.toString().trim().split("\n")).toEqual([
    "format",
    "scrub",
    "checks",
    "scripts",
    "shared-units",
    "cli-units",
    "server-units",
    "plugin-units",
    "plugin-e2e",
    "harness",
    "daemon-e2e",
    "app",
  ]);
});

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const write = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const who = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid"];
function gitIn(root: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...who, ...args], {
    cwd: root,
    env: { ...gitEnv, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

/** A committed repository; fixture Git keeps away from the user's config and hooks. */
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "hoorse-keys-"));
  roots.push(root);
  write(root, files);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const run = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd: root,
      env: { ...env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
      stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  };
  run("init", "-q");
  run("add", "-A");
  run(...who, "commit", "-q", "-m", "fixture");
  return root;
}

const SERVER = {
  "package.json": '{"name":"fixture"}\n',
  "bun.lock": "lock 1\n",
  "docs/z.md": "# docs\n",
  "scripts/preload.ts": "export {};\n",
  "scripts/unread.ts": "export {};\n",
  "packages/protocol/src/x.ts": "export const x = 1;\n",
  "packages/protocol/src/x.test.ts": "test\n",
  "packages/app/src/y.ts": "export const y = 1;\n",
  "packages/server/package.json": '{"dependencies":{"@hoorse/protocol":"*"}}\n',
  "packages/server/bunfig.toml": '[test]\npreload = ["../../scripts/preload.ts"]\n',
  "packages/server/src/a.test.ts":
    'import { a } from "./a";\nconst data = new URL("./data.json", import.meta.url);\n',
  "packages/server/src/a.ts": 'export { b as a } from "./b";\n',
  "packages/server/src/b.ts": "export const b = 1;\n",
  "packages/server/src/data.json": "{}\n",
  "packages/server/src/unrelated.ts": "export const u = 1;\n",
  "packages/server/src/other.test.ts": 'import "./unrelated";\n',
  "packages/server/src/fixture.json": "{}\n",
  "packages/server/src/fixtures/read-by-name.txt": "x\n",
};

/** A gate unit's key after committing each edit. */
function keyAfter(root: string, unit: string, edit?: [string, string]) {
  if (edit) {
    write(root, { [edit[0]]: edit[1] });
    gitIn(root, "add", "-A");
    gitIn(root, "commit", "-q", "-m", "edit");
  }
  return unitKey(keyer(root, commitEntries(join(root, ".git"), "HEAD")), unit);
}

describe("the gate's job keys", () => {
  test("carry the AOT build of OpenCode the tests boot, in the jobs that boot it", () => {
    const root = repo(SERVER);
    const k = keyer(root, commitEntries(join(root, ".git"), "HEAD"));
    const key = (unit: string, aot?: string) =>
      unitKey(k, unit, { suffix: keySuffix(unit, "nsh 0.10.0", aot) });
    for (const unit of ["server-units", "plugin-e2e", "daemon-e2e", "harness", "scripts"]) {
      expect([unit, key(unit, "a".repeat(64)) !== key(unit)]).toEqual([unit, true]);
      expect([unit, key(unit, "a".repeat(64)) !== key(unit, "b".repeat(64))]).toEqual([unit, true]);
    }
    for (const unit of ["format", "scrub", "checks", "app"])
      expect([unit, key(unit, "a".repeat(64)) === key(unit)]).toEqual([unit, true]);
    // Without a staged build the keys are the ones recorded before the build existed.
    expect(keySuffix("plugin-e2e", "nsh 0.10.0", undefined)).toBeUndefined();
    expect(keySuffix("app", "nsh 0.10.0", undefined)).toBe("nsh 0.10.0");
  });

  test("cover the job's paths and what their code reaches, preloads among it", () => {
    const root = repo(SERVER);
    let key = keyAfter(root, "server-units");
    for (const [path, read] of [
      ["packages/server/src/b.ts", true],
      ["packages/server/src/data.json", true],
      ["scripts/preload.ts", true], // bunfig.toml's preload, outside the job's paths
      ["packages/server/src/fixtures/read-by-name.txt", true],
      ["packages/protocol/src/x.test.ts", true],
      ["bun.lock", true], // a root file
      ["packages/app/src/y.ts", false],
      ["scripts/unread.ts", false],
      ["docs/z.md", false],
    ] as const) {
      const next = keyAfter(root, "server-units", [path, `// ${path} changed\n`]);
      expect([path, next !== key]).toEqual([path, read]);
      key = next;
    }
  });

  test("a release's version in a root manifest reruns nothing; in a package's own it reruns that package's jobs", () => {
    const root = repo(SERVER);
    const manifest = (version: string, x: string) =>
      `{\n  "version": "${version}",\n  "dependencies": {\n    "x": "${x}"\n  }\n}\n`;
    const key = keyAfter(root, "server-units", ["package.json", manifest("0.1.12", "1.0.0")]);
    const edit = (path: string, version: string, x: string) =>
      keyAfter(root, "server-units", [path, manifest(version, x)]);
    expect(edit("package.json", "0.1.13", "1.0.0")).toBe(key);
    expect(edit("package.json", "0.1.13", "1.0.1")).not.toBe(key);
    const before = edit("packages/server/package.json", "0.1.12", "1.0.0");
    expect(edit("packages/server/package.json", "0.1.13", "1.0.0")).not.toBe(before);
  });
});

test("the app cargo target is keyed by NSH commit and the app's Rust manifests", () => {
  const version = "nsh 0.9.0 (fa13dbd nightly 2026-12-14)";
  const layout = {
    "packages/app/nsh.json": '{"name":"app"}\n',
    "packages/app/nsh.lock": "lock 1\n",
    "packages/app/native/x/Cargo.toml": '[package]\nname = "x"\n',
    "packages/app/native/x/core/Cargo.toml": '[package]\nname = "x-core"\n',
    "packages/app/ext/y/Cargo.lock": "version = 3\n",
  };
  const [a, b] = [
    mkdtempSync(join(tmpdir(), "hoorse-cargo-key-")),
    mkdtempSync(join(tmpdir(), "hoorse-cargo-key-")),
  ];
  roots.push(a, b);
  write(a, layout);
  write(b, layout);
  const key = cargoTargetKey(a, version);
  expect(key).toStartWith("fa13dbd-");
  expect(cargoTargetKey(b, version)).toBe(key);
  expect(cargoTargetKey(a, "nsh 0.9.0 (edf8be2 nightly 2026-12-12)")).not.toBe(key);
  expect(cargoTargetKey(a, undefined)).not.toBe(key);
  const manifest = (own: string, build: number, name = "app") =>
    write(a, {
      "packages/app/nsh.json": `{\n  "name": "${name}",\n  "version": "${own}",\n  "build": ${build}\n}\n`,
    });
  manifest("0.1.12", 101120999);
  const released = cargoTargetKey(a, version);
  manifest("0.1.13", 101130999);
  expect(cargoTargetKey(a, version)).toBe(released);
  manifest("0.1.13", 101130999, "other");
  expect(cargoTargetKey(a, version)).not.toBe(released);
  write(a, layout);
  writeFileSync(join(a, "packages/app/native/x/core/Cargo.toml"), '[package]\nname = "changed"\n');
  expect(cargoTargetKey(a, version)).not.toBe(key);
  write(a, layout);
  mkdirSync(join(a, "packages/app/native/x/target"), { recursive: true });
  writeFileSync(join(a, "packages/app/native/x/target/ignored.txt"), "ignored\n");
  expect(cargoTargetKey(a, version)).toBe(key);
});

test("a job's environment keeps the host's Rust compiler cache, and drops a wrapper that is not installed", () => {
  const dir = mkdtempSync(join(tmpdir(), "hoorse-sccache-"));
  roots.push(dir);
  const wrapper = join(dir, "sccache");
  writeFileSync(wrapper, "#!/bin/sh\n");
  const names = ["RUSTC_WRAPPER", "SCCACHE_DIR", "SCCACHE_CACHE_SIZE"] as const;
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    Object.assign(process.env, { RUSTC_WRAPPER: wrapper, SCCACHE_DIR: join(dir, "store") });
    delete process.env.SCCACHE_CACHE_SIZE;
    const env = jobEnv(join(dir, "tmp"));
    expect(env).toMatchObject({ RUSTC_WRAPPER: wrapper, SCCACHE_DIR: join(dir, "store") });
    expect(env).not.toHaveProperty("SCCACHE_CACHE_SIZE");
    process.env.RUSTC_WRAPPER = join(dir, "missing");
    expect(jobEnv(join(dir, "tmp"))).not.toHaveProperty("RUSTC_WRAPPER");
    expect(jobEnv(join(dir, "tmp"))).not.toHaveProperty("SCCACHE_DIR");
  } finally {
    for (const name of names) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
});

describe("the shared cache", () => {
  const temp = () => {
    const root = mkdtempSync(join(tmpdir(), "hoorse-cache-"));
    roots.push(root);
    return root;
  };
  const day = 24 * 60 * 60 * 1000;
  const aged = (path: string, days: number) => {
    mkdirSync(path, { recursive: true });
    const at = new Date(Date.now() - days * day);
    utimesSync(path, at, at);
  };

  test("pruning drops old stores and stages", () => {
    const root = temp();
    aged(join(root, "store/ci-web-export/old"), 15);
    aged(join(root, "store/ci-web-export/new"), 13);
    aged(join(root, "store/.stage-1"), 2);
    aged(join(root, "tools/bun-1"), 90);
    pruneShared(root);
    expect(readdirSync(join(root, "store/ci-web-export"))).toEqual(["new"]);
    expect(readdirSync(join(root, "store"))).toEqual(["ci-web-export"]);
    expect(readdirSync(root).toSorted()).toEqual(["store", "tools"]);
  });

  test("Rust targets past the cap go, but for the run's own, which goes only when it is past it alone", () => {
    const root = temp();
    const kb = 1024;
    const target = (name: string, size: number) => {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, "lib.rlib"), Buffer.alloc(size * kb, 1));
      return join(root, name);
    };
    target("old-1", 400);
    target("old-2", 400);
    const own = target("own", 400);
    pruneCargoTargets(own, 2000 * kb);
    expect(readdirSync(root).toSorted()).toEqual(["old-1", "old-2", "own"]);
    pruneCargoTargets(join(root, "never-built"), 1000 * kb);
    expect(readdirSync(root).toSorted()).toEqual(["old-1", "old-2", "own"]);
    pruneCargoTargets(own, 1000 * kb);
    expect(readdirSync(root)).toEqual(["own"]);
    pruneCargoTargets(own, 100 * kb);
    expect(readdirSync(root)).toEqual([]);
  });

  test("the pinned Bun in the cache is used as it is, with no download", () => {
    const f = bunFixture({ installed: true });
    const result = runEnsureTools(f);
    expect(result).toMatchObject({ ok: true, downloads: 0, logs: [] });
    expect(result.bun).toBe(join(f.cache, "tools", `bun-${PINNED_BUN}`));
    expect(readlinkSync(join(result.bun, "bunx"))).toBe("bun");
  });

  test("a Bun zip that fails the pinned SHA-256 is rejected and leaves nothing installed", () => {
    const f = bunFixture();
    const result = runEnsureTools(f);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("fails its SHA-256");
    expect(result.downloads).toBe(1);
    expect(readdirSync(join(f.cache, "tools")).filter((name) => name.startsWith("bun-"))).toEqual(
      [],
    );
  });

  // The GitHub setup-bun action and Trustme read the same file as ensureTools.
  test("scripts/bun-version.txt names one stable release", () => {
    expect(PINNED_BUN).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

const PINNED_BUN = readFileSync(join(import.meta.dirname, "bun-version.txt"), "utf8").trim();

function bunFixture({ installed = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "hoorse-bun-"));
  roots.push(root);
  const cache = join(root, "cache");
  const home = join(root, "home");
  const node = join(cache, "tools", "node-v26.15.1-darwin-arm64", "bin");
  mkdirSync(node, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(node, "node"), "#!/bin/sh\necho v26.15.1\n", { mode: 0o755 });
  // A stand-in for the release zip: its hash is not the pinned one, so it is only ever rejected.
  const zipRoot = join(root, "zip");
  const bunDir = join(zipRoot, "bun-darwin-aarch64");
  mkdirSync(bunDir, { recursive: true });
  const fakeBun = `#!/bin/sh\necho "${PINNED_BUN}"\n`;
  writeFileSync(join(bunDir, "bun"), fakeBun, { mode: 0o755 });
  const zip = join(root, "bun.zip");
  const zipped = Bun.spawnSync(["zip", "-q", "-r", zip, "bun-darwin-aarch64"], { cwd: zipRoot });
  if (zipped.exitCode !== 0) throw new Error(zipped.stderr.toString());
  if (installed) {
    const dir = join(cache, "tools", `bun-${PINNED_BUN}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bun"), fakeBun, { mode: 0o755 });
  }
  return { cache, home, zip };
}

function runEnsureTools(fixture: ReturnType<typeof bunFixture>) {
  const script = `
    const zip = new Uint8Array(await Bun.file(${JSON.stringify(fixture.zip)}).arrayBuffer());
    const release = "https://github.com/oven-sh/bun/releases/download/bun-v${PINNED_BUN}/bun-darwin-aarch64.zip";
    let downloads = 0;
    globalThis.fetch = async (url) => {
      if (String(url) !== release) throw new Error("unexpected fetch " + url);
      downloads++;
      return new Response(zip, { status: 200 });
    };
    const { ensureTools } = await import(${JSON.stringify(join(import.meta.dirname, "ci-local.ts"))});
    const logs = [];
    try {
      const dirs = await ensureTools((line) => logs.push(line));
      console.log(JSON.stringify({ ok: true, bun: dirs.bun, logs, downloads }));
    } catch (error) {
      console.log(JSON.stringify({ ok: false, error: error.message, logs, downloads }));
    }
  `;
  const child = Bun.spawnSync([process.execPath, "-e", script], {
    env: { ...process.env, HOME: fixture.home, HOORSE_CACHE_DIR: fixture.cache, NSH_HOME: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());
  const lines = child.stdout.toString().trim().split("\n");
  return JSON.parse(lines[lines.length - 1] ?? "{}");
}

const REPO = join(import.meta.dirname, "..");

// cc-based build scripts (ring, zstd-sys, onig_sys, quickjs-jit-sys) re-run when MACOSX_DEPLOYMENT_TARGET changes, and
// every crate downstream of them recompiles (about 35 crates, 170 s). NSH sets it from the manifest's macOS minimum, so
// the app and native/harness, which share one cargo target, must declare the same one or each build undoes the other's.
test("the app and native/harness build with the same macOS deployment target", () => {
  const minimum = (manifest: string) =>
    JSON.parse(readFileSync(join(REPO, manifest), "utf8")).macos?.infoPlist?.LSMinimumSystemVersion;
  expect(minimum("packages/app/native/harness/nsh.json")).toBeString();
  expect(minimum("packages/app/native/harness/nsh.json")).toBe(minimum("packages/app/nsh.json"));
});
const CLI = "packages/cli";
const SERVER_PACKAGE = "packages/server";

// What `bun test` prints when it only lists: its banner, one line once no test matched and, with
// CI=true as in a gate job, each file's name as it loads it. Anything else is not a listing.
const BUN_BANNER = /^bun test v\S+ \(\w+\)( \d+x PARALLEL)?$/;
const MATCHED_NONE =
  /^error: regex "\(\?!\)" matched 0 tests\. Searched (\d+) files? \(skipping \d+ tests?\) \[[\d.]+m?s\]$/;

/** The `[test]` settings of a package's bunfig.toml that choose files; `preload` only loads code. */
const FILE_SETTINGS = new Set(["pathIgnorePatterns", "root"]);
const STAND_IN = 'import { test } from "bun:test";\ntest("listed", () => {});\n';

/**
 * A copy of `cwd`'s layout for listing: each of its code files holds one test, and its bunfig.toml
 * only the settings that choose files. Bun applies its own rules for names, path arguments and
 * ignore patterns, as in the package, and loads nothing: listing the server's files through its
 * preloads and imports took 40 s of CPU, and passed the test's 120 s on a loaded machine.
 */
function layoutOf(cwd: string, into: string) {
  const root = join(REPO, cwd);
  for (const file of new Bun.Glob("**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}").scanSync({
    cwd: root,
    dot: true,
  })) {
    if (file.split("/").includes("node_modules")) continue;
    mkdirSync(dirname(join(into, file)), { recursive: true });
    writeFileSync(join(into, file), STAND_IN);
  }
  const config = join(root, "bunfig.toml");
  const parsed = existsSync(config) ? Bun.TOML.parse(readFileSync(config, "utf8")) : {};
  const section = Object.entries((parsed as { test?: Record<string, unknown> }).test ?? {});
  const settings = section.filter(([key]) => key !== "preload");
  const unknown = settings.map(([key]) => key).filter((key) => !FILE_SETTINGS.has(key));
  if (unknown.length > 0)
    throw new Error(
      `${cwd}/bunfig.toml sets test.${unknown.join(",")}: say here whether it chooses files`,
    );
  const lines = settings.map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
  writeFileSync(join(into, "bunfig.toml"), `[test]\n${lines.join("\n")}\n`);
}

/**
 * The files `bun test <args>` runs in `cwd`, by repository path, as Bun itself lists them: run in
 * layoutOf(cwd) with a test-name pattern no test matches, it runs no test and names each file it
 * selects in its JUnit report. Throws, with Bun's output, when Bun printed anything else or searched
 * other files than the report names.
 */
function bunTestFiles(cwd: string, args: string[]): string[] {
  const out = mkdtempSync(join(tmpdir(), "hoorse-bun-list-"));
  using _removal = removeAfter(out);
  const layout = join(out, "layout");
  mkdirSync(layout);
  layoutOf(cwd, layout);
  const report = join(out, "report.xml");
  const listing = Bun.spawnSync(
    [
      process.execPath,
      "test",
      ...args,
      "-t",
      "(?!)",
      "--reporter=junit",
      `--reporter-outfile=${report}`,
    ],
    {
      cwd: layout,
      env: { ...process.env, NO_COLOR: "1" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const lines = (output: Buffer) =>
    output
      .toString()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const [stdout, stderr] = [lines(listing.stdout), lines(listing.stderr)];
  const files = [...readFileSync(report, "utf8").matchAll(/ file="([^"]+)"/g)];
  const listed = [...new Set(files.map(([, file]) => join(cwd, file)))];
  const loaded = new Set(files.map(([, file]) => `${file}:`));
  const searched = stderr.flatMap((line) => MATCHED_NONE.exec(line)?.[1] ?? []);
  const other = [
    ...stdout.filter((line) => !BUN_BANNER.test(line)),
    ...stderr.filter((line) => !loaded.has(line) && !MATCHED_NONE.test(line)),
  ];
  if (other.length > 0 || searched.length !== 1 || Number(searched[0]) !== listed.length)
    throw new Error(
      `bun test ${args.join(" ")} in ${cwd} did more than list ${listed.length} files:\n${listing.stdout.toString()}${listing.stderr.toString()}`,
    );
  return listed;
}

/** Whether `path` is `directory` or lies in it, both from the repository root. */
function within(directory: string, path: string): boolean {
  const rest = relative(join(REPO, directory), join(REPO, path));
  return !rest.startsWith("..") && !isAbsolute(rest);
}

/** A step's `bun test` arguments, also through a package script that runs `bun test`. */
function bunTestArgs(cwd: string, command: string): string[] | undefined {
  const words = command.split(" ");
  if (words[0] !== "bun") return undefined;
  if (words[1] === "test") return words.slice(2);
  if (words[1] !== "run") return undefined;
  const scripts = JSON.parse(readFileSync(join(REPO, cwd, "package.json"), "utf8")).scripts ?? {};
  const script: string | undefined = scripts[words[2]];
  if (!script?.startsWith("bun test ")) return undefined;
  return [
    ...script
      .split(" ")
      .slice(2)
      .map((arg) => arg.replaceAll("'", "")),
    ...words.slice(3),
  ];
}

const bunSteps = () =>
  JOBS.flatMap((job) =>
    job.steps.map(([label, cwd, , command]) => ({
      at: `${job.name}: ${label}`,
      cwd,
      args: bunTestArgs(cwd, command),
    })),
  );

/**
 * The CI steps that run each of a package's test files, as Bun lists them; its steps that are no Bun
 * suite; and the Bun steps of other directories that reach into it.
 */
function packageRuns(pkg: string) {
  const steps = bunSteps();
  const elsewhere = steps
    .filter(({ cwd, args }) => cwd !== pkg && args)
    .flatMap(({ cwd, args }) => {
      const names = args!.filter((arg) => !arg.startsWith("-"));
      return names.length ? names.map((name) => join(cwd, name)) : [cwd];
    })
    .filter((path) => within(path, pkg) || within(pkg, path));
  const own = steps
    .filter(({ cwd, args }) => cwd === pkg && args)
    .map(({ at, args }) => ({ at, files: bunTestFiles(pkg, args!) }));
  const runs = bunTestFiles(pkg, ["--isolate"]).map((file) => ({
    file,
    steps: own.filter((step) => step.files.includes(file)).map((step) => step.at),
  }));
  const notBun = steps.filter(({ cwd, args }) => cwd === pkg && !args).map(({ at }) => at);
  return { elsewhere, notBun, runs };
}

test("every CLI test file runs in exactly one CI step, and no Bun step names a missing file", () => {
  // Bun reads a name without ./ as a filter on paths, and a named file that doesn't exist as nothing.
  const named = bunSteps().flatMap(({ cwd, args }) =>
    (args ?? []).filter((arg) => !arg.startsWith("-")).map((name) => ({ cwd, name })),
  );
  for (const { name } of named) expect(name).toStartWith("./");
  const missing = named
    .map(({ cwd, name }) => join(cwd, name))
    .filter((path) => !existsSync(join(REPO, path)));
  const { elsewhere, notBun, runs } = packageRuns(CLI);
  expect(runs.length).toBeGreaterThan(0);
  expect({
    missing,
    notBun,
    elsewhere,
    notOnce: runs.filter((run) => run.steps.length !== 1),
  }).toEqual({ missing: [], notBun: [], elsewhere: [], notOnce: [] });
}, 60_000);

test("every server test file runs in exactly one CI step, or no step and SERVER_UNRUN says why", () => {
  const unrun = Object.keys(SERVER_UNRUN).map((file) => join(SERVER_PACKAGE, file));
  const { elsewhere, notBun, runs } = packageRuns(SERVER_PACKAGE);
  expect(runs.length).toBeGreaterThan(0);
  expect({
    notBun,
    elsewhere,
    notOnce: runs.filter((run) => run.steps.length !== (unrun.includes(run.file) ? 0 : 1)),
    unknown: unrun.filter((file) => !runs.some((run) => run.file === file)),
  }).toEqual({ notBun: [], elsewhere: [], notOnce: [], unknown: [] });
}, 120_000);

test("every oc-plugin test file runs in exactly one CI step", () => {
  const { elsewhere, notBun, runs } = packageRuns(PLUGIN);
  expect(runs.length).toBeGreaterThan(100);
  expect({
    notBun,
    elsewhere,
    notOnce: runs.filter((run) => run.steps.length !== 1),
  }).toEqual({
    notBun: ["checks: plugin typecheck", "checks: plugin lint"],
    elsewhere: [],
    notOnce: [],
  });
}, 120_000);

test("the background launcher preserves the guarded PID, arguments and exit status", async () => {
  const env = { ...process.env };
  delete env.HOORSE_NORMAL_PRIORITY;
  delete env.HOORSE_WORKLOAD_PRIORITY;
  const command = await runGroup(
    [
      "/bin/sh",
      join(import.meta.dirname, "run-background.sh"),
      "/bin/sh",
      "-c",
      'printf "%s\\n" "$$" "$1" "${HOORSE_WORKLOAD_PRIORITY:-}"; exit 27',
      "background-fixture",
      "argument with spaces",
    ],
    { env },
  );
  expect(command.status).toBe(27);
  const marker = process.platform === "darwin" ? "utility" : "";
  expect(command.stdout).toBe(`${command.pid}\nargument with spaces\n${marker}\n`);
}, 60_000);

test("the background launcher honors the normal-priority opt-out", async () => {
  const command = await runGroup(
    [
      "/bin/sh",
      join(import.meta.dirname, "run-background.sh"),
      "/bin/sh",
      "-c",
      'test -z "${HOORSE_WORKLOAD_PRIORITY:-}"',
    ],
    { env: { ...process.env, HOORSE_WORKLOAD_PRIORITY: "", HOORSE_NORMAL_PRIORITY: "1" } },
  );
  expect(command.status).toBe(0);
});

// prettier-ignore
const TREE = ("package.json packages/app/src/screen.tsx packages/app/src/components/markdown/streaming.fixture.md " +
  "packages/server/src/daemon.ts packages/protocol/src/messages.ts docs/testing.md STATUS.md packages/server/CLAUDE.md " +
  "scripts/ci-local.ts scripts/run-background.sh packages/app/src/screen.test.tsx packages/server/src/daemon.test.ts packages/server/src/test-utils/host.ts " +
  "packages/oc-plugin/src/index.ts packages/oc-plugin/src/work/shared.ts packages/oc-plugin/src/work/state.ts")
  .split(" ").map((path, index) => `100644 blob ${index}\t${path}`);
const UNITS = JOBS.map((job) => job.name);

/** The units whose key changes when a file's content (or the tools) changes. */
function rerun(path: string, tools?: string, sources = false) {
  const after = TREE.map((entry) =>
    entry.endsWith(`\t${path}`) ? entry.replace(" blob ", " blob x") : entry,
  );
  const key = (unit: string, entries: string[], o = {}) =>
    inputKey(unit, entries, { sources, ...o });
  return UNITS.filter((unit) => key(unit, TREE) !== key(unit, after, { tools }));
}

test("a process group that has emptied is never signalled: its ID may be another group's by then", async () => {
  const child = Bun.spawn(["/bin/sh", "-c", "exit 0"], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
  });
  await track(child);
  using kill = spyOn(process, "kill");
  expect(await killGroups()).toEqual([]);
  expect(kill.mock.calls.filter(([pid]) => pid === -child.pid)).toEqual([]);
}, 60_000);

describe("input keys", () => {
  test("documentation is no test input; a Markdown fixture is", () => {
    const docs = "docs/testing.md STATUS.md LICENSE packages/server/CLAUDE.md";
    for (const path of docs.split(" ")) expect(isDocsOnly(path)).toBe(true);
    expect(isDocsOnly("packages/app/src/components/markdown/streaming.fixture.md")).toBe(false);
  });

  test("the same commit keeps every key; a docs-only change only the formatter's and the scrub guard's", () => {
    expect(rerun("none")).toEqual([]);
    for (const path of ["docs/testing.md", "STATUS.md", "packages/server/CLAUDE.md"])
      expect(rerun(path)).toEqual(["format", "scrub"]);
  });

  test("a server change leaves the app job and the shared packages' jobs alone", () => {
    const units = rerun("packages/server/src/daemon.ts");
    for (const unit of ["app", "shared-units"]) expect(units).not.toContain(unit);
    for (const unit of ["server-units", "daemon-e2e", "checks"]) expect(units).toContain(unit);
  });

  test("an app change, a Markdown fixture's too, leaves the server's jobs alone", () => {
    const fixture = "packages/app/src/components/markdown/streaming.fixture.md";
    for (const path of ["packages/app/src/screen.tsx", fixture]) {
      const units = rerun(path);
      expect(units).toContain("app");
      expect(units).not.toContain("server-units");
    }
  });

  test("a script reruns only the jobs that read scripts", () => {
    expect(rerun("scripts/ci-local.ts")).toEqual(["format", "scrub", "checks", "scripts"]);
    for (const path of [
      "packages/server/src/daemon.test.ts",
      "packages/server/src/test-utils/host.ts",
    ])
      expect(rerun(path)).not.toContain("app");
  });

  test("the gate has studio's 12 CPU slots unless HOORSE_CI_CPU_SLOTS sets another count", () => {
    expect(cpuSlots(undefined)).toBe(12);
    expect(cpuSlots("")).toBe(12);
    expect(cpuSlots("8")).toBe(8);
    for (const value of ["0", "-2", "1.5", "eight"]) expect(() => cpuSlots(value)).toThrow();
  });

  test("a test-only change keeps every job's source key", () => {
    expect(rerun("packages/app/src/screen.test.tsx", undefined, true)).toEqual([]);
    expect(rerun("packages/app/src/screen.tsx", undefined, true)).toContain("app");
  });

  test("a shared package, a root file or other tools change every key", () => {
    // oc-plugin reads none of Hoorse's packages.
    const hoorse = UNITS.filter((unit) => !unit.startsWith("plugin-"));
    expect(rerun("packages/protocol/src/messages.ts")).toEqual(hoorse);
    expect(rerun("packages/oc-plugin/src/work/shared.ts")).toEqual(UNITS);
    expect(rerun("package.json")).toEqual(UNITS);
    expect(rerun("none", "bun 0.0.0")).toEqual(UNITS);
  });

  test("a plugin file the protocol does not import leaves the app job alone", () => {
    const units = rerun("packages/oc-plugin/src/work/state.ts");
    expect(units).toEqual(UNITS.filter((unit) => unit !== "app"));
    expect(rerun("packages/oc-plugin/src/index.ts")).toEqual(units);
  });

  test("the step launcher changes every job key, including source-only keys", () => {
    expect(rerun("scripts/run-background.sh")).toEqual(UNITS);
    expect(rerun("scripts/run-background.sh", undefined, true)).toEqual(UNITS);
  });
});

describe("planning a run", () => {
  const plan = (
    failed: string[],
    options: {
      force?: boolean;
      only?: string[];
      full?: boolean;
      quick?: boolean;
      noCache?: boolean;
    } = {},
    changed: string[] = [],
  ) => {
    const passed = (unit: string) => !failed.includes(unit);
    const result = planGate(passed, { sha: "", common: "", ...options }, changed);
    return { run: result.run.map((job) => job.name) };
  };
  const always = JOBS.filter((job) => !job.whenChanged).map((job) => job.name);

  test("a rerun repeats only what failed", () => {
    // The scrub guard reads history and the owner's patterns: no pass on the same files counts.
    expect(plan([])).toEqual({ run: ["scrub"] });
    expect(plan(["server-units"])).toEqual({ run: ["scrub", "server-units"] });
    expect(plan(["app"])).toEqual({ run: ["scrub", "app"] });
  });

  test("a job GitHub passed on the commit is left to it, whatever --force and --no-cache say", () => {
    const github = new Map([["plugin-e2e", "https://example.test/run"]]);
    const names = (options: object) =>
      planGate(() => false, { sha: "", common: "", ...options }, [], github).run.map(
        (job) => job.name,
      );
    expect(names({ noCache: true })).not.toContain("plugin-e2e");
    expect(names({ force: true })).not.toContain("plugin-e2e");
    expect(names({ noCache: true })).toContain("plugin-units");
    expect(planGate(() => false, { sha: "", common: "" }).run.map((job) => job.name)).toContain(
      "plugin-e2e",
    );
  });

  test("--force runs every selected job, and --only the named jobs", () => {
    expect(plan([], { force: true })).toEqual({ run: always });
    expect(plan([], { force: true, only: ["checks"] }).run).toEqual(["checks"]);
    expect(plan([], { force: true, only: ["app"] }).run).toEqual(["app"]);
    // Without --force a pass on the inputs still keeps an --only job out.
    expect(plan([], { only: ["app"] }).run).toEqual([]);
  });

  test("--no-cache ignores recorded passes and runs every selected job; --quick is the default selection", () => {
    expect(plan([], { noCache: true })).toEqual({ run: always });
    expect(plan([], { noCache: true, only: ["app"] }).run).toEqual(["app"]);
    expect(plan([], { quick: true })).toEqual({ run: ["scrub"] });
    expect(plan(["server-units"], { quick: true })).toEqual({ run: ["scrub", "server-units"] });
  });
});

test("verdicts", () => {
  expect(verdict(["pass", "reused"])).toBe("pass");
  expect(verdict(["pass", "reused", "deferred"])).toBe("pass");
  expect(verdict(["pass", "skipped", "not run"])).toBe("fail");
  expect(verdict(["pass", "not run"])).toBeUndefined();
  expect(verdict(["deferred", "not run"])).toBeUndefined();
});

describe("reruns of failed files", () => {
  test("a Bun run reruns the files its report shows failing, all of them when it misses one", () => {
    const suite = (file: string, failures: number) =>
      `<testsuite name="${file}" file="${file}" tests="1" failures="${failures}" skipped="0" time="0" hostname="h">`;
    // The console names a passing file that prints, and loses a name with a space in it.
    const xml = `<testsuites>\n${suite("a b.test.ts", 1)}\n${suite("loud.test.ts", 0)}\n</testsuites>`;
    const log = "loud.test.ts:\nhello\n 1 fail\nRan 2 tests across 2 files. [3.00ms]";
    expect(bunRetry(xml, log)).toEqual(["a b.test.ts"]);
    // A crashed worker's file has no suite: the counts differ, and the whole step runs again.
    expect(bunRetry(xml, log.replace("2 files", "3 files"))).toBeUndefined();
    expect(bunRetry(xml, "")).toBeUndefined();
    expect(
      bunRetry(`<testsuites>\n${suite("loud.test.ts", 0)}\n</testsuites>`, log),
    ).toBeUndefined();
    // A test that runs bun test itself prints that run's count first; the suite's own count comes last.
    const nested = "Ran 9 tests across 1 file. [39.90s]\n" + log;
    expect(bunRetry(xml, nested)).toEqual(["a b.test.ts"]);
    const named = "/tmp/hoorse-ci.1/retry.files";
    const command = "bun test --parallel=3 ./src ./tests/a.test.ts --path-ignore-patterns=x";
    const expected = `bun test --parallel=3 --path-ignore-patterns=x --files-from=${named}`;
    expect(retry(command, named)).toBe(expected);
  });

  test("a Bun report names each failing file's first failing case", () => {
    const xml = `<testsuites>
  <testsuite name="./a.test.ts" file="./a.test.ts" tests="2" failures="1" skipped="0" time="0" hostname="h">
    <testcase name="passes" classname="" time="0" file="a.test.ts" line="2" assertions="1" />
    <testcase name="fails with detail" classname="" time="0" file="a.test.ts" line="3" assertions="1">
      <failure type="AssertionError" message="expect(received).toBe(expected)&#10;&#10;Expected: &quot;b&quot;&#10;">x</failure>
    </testcase>
  </testsuite>
  <testsuite name="b.test.ts" file="b.test.ts" tests="1" failures="1" skipped="0" time="0" hostname="h">
    <testcase name="throws" classname="" time="0" file="b.test.ts" line="2" assertions="0">
      <failure type="Error" message="boom here">x</failure>
    </testcase>
  </testsuite>
  <testsuite name="c.test.ts" file="c.test.ts" tests="1" failures="0" skipped="0" time="0" hostname="h" />
</testsuites>`;
    expect([...junitCauses(xml)]).toEqual([
      ["a.test.ts", "fails with detail: expect(received).toBe(expected)"],
      ["b.test.ts", "throws: boom here"],
    ]);
  });

  test("a failed Bun file runs again alone: a pass makes it a flake, a second failure fails the step", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoorse-ci-flake-"));
    roots.push(dir);
    const failing = (file: string) =>
      `<testsuites><testsuite name="${file}" file="${file}" tests="1" failures="1" skipped="0" time="0" hostname="h">
<testcase name="case" classname="" time="0" file="${file}" line="1" assertions="0"><failure type="Error" message="boom">x</failure></testcase></testsuite></testsuites>`;
    /** Runs a Bun step whose first attempt fails; the second one fails too, or passes. */
    const run = async (secondPasses: boolean) => {
      const commands: string[] = [];
      const log = join(dir, "x.log");
      writeFileSync(log, "");
      const j = fakeJobRun({
        job: {
          name: "x",
          inputs: "code",
          steps: [["unit", "", 1, "bun test --parallel=3 ./a.test.ts ./b.test.ts"]],
        },
        tmp: dir,
        run: fakeRun({ out: dir, tree: dir }),
        // A run narrowed by --changed: its rerun must not be.
        since: { base: "abc", files: [] },
        flake: (step, file, reason) => j.flaky.push({ step, file, reason }),
        step: async (label, command, _cwd, _slots, _env, fd) => {
          commands.push(command);
          const passes = commands.length > 1 && secondPasses;
          const out = /--reporter-outfile=(\S+)/.exec(command)![1];
          writeFileSync(out, passes ? "<testsuites></testsuites>" : failing("a.test.ts"));
          // The step's own output, and another lane's summary in the job's log, which a lane's
          // retry must not read as its own.
          appendFileSync(log, "Ran 149 tests across 21 files.\n");
          appendFileSync(fd ?? log, "Ran 1 test across 1 file.\n");
          if (!passes) j.failed.push(label);
          return passes;
        },
      });
      await gateJob(j);
      return { j, commands };
    };
    const flaky = await run(true);
    expect(flaky.j.failed).toEqual([]);
    expect(flaky.j.outcome).toEqual({ unit: [] });
    expect(flaky.j.flaky).toEqual([{ step: "unit", file: "a.test.ts", reason: "case: boom" }]);
    expect(flaky.commands[0]).toContain("--changed=abc");
    // The rerun: the failed file only, one worker, not narrowed.
    const list = /--files-from=(\S+)/.exec(flaky.commands[1])![1];
    expect(readFileSync(list, "utf8")).toBe("./a.test.ts\n");
    expect(flaky.commands[1]).not.toMatch(/--parallel|--changed/);
    const broken = await run(false);
    expect(broken.j.failed.length).toBe(2);
    expect(broken.j.flaky).toEqual([]);
    expect(broken.j.outcome).toEqual({ unit: ["a.test.ts"] });
  });

  test("in a job with lanes a failed file's rerun waits until the other lanes have ended", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoorse-ci-flake-lanes-"));
    roots.push(dir);
    const log = join(dir, "x.log");
    writeFileSync(log, "");
    const order: string[] = [];
    const failing = `<testsuites><testsuite name="a.test.ts" file="a.test.ts" tests="1" failures="1" skipped="0" time="0" hostname="h">
<testcase name="case" classname="" time="0" file="a.test.ts" line="1" assertions="0"><failure type="Error" message="boom">x</failure></testcase></testsuite></testsuites>`;
    const j = fakeJobRun({
      job: {
        name: "x",
        inputs: "code",
        steps: [
          ["unit", "", 1, "bun test --parallel=3 ./a.test.ts"],
          ["slow", "", 1, "bun test ./b.test.ts"],
        ],
        lanes: [["unit"], ["slow"]],
      },
      tmp: dir,
      run: fakeRun({ out: dir, tree: dir }),
      flake: (step, file, reason) => j.flaky.push({ step, file, reason }),
      step: async (label, command, _cwd, _slots, _env, fd = j.log) => {
        if (label === "slow") {
          await Bun.sleep(100);
          appendFileSync(fd, "Ran 1 test across 1 file.\n");
          order.push("slow ended");
          return true;
        }
        const again = label.includes("again");
        order.push(again ? "unit rerun" : "unit failed");
        const out = /--reporter-outfile=(\S+)/.exec(command)![1];
        writeFileSync(out, again ? "<testsuites></testsuites>" : failing);
        appendFileSync(fd, "Ran 1 test across 1 file.\n");
        if (!again) j.failed.push(label);
        return again;
      },
    });
    await gateJob(j);
    // The failing lane ends first, but its rerun starts only after the slow lane.
    expect(order).toEqual(["unit failed", "slow ended", "unit rerun"]);
    expect(j.failed).toEqual([]);
    expect(j.flaky.map((flake) => flake.file)).toEqual(["a.test.ts"]);
  });

  test("a Bun JUnit report passes files that ran a case without a failure, not their nested suites", () => {
    // Bun 1.4.4, --reporter=junit: files are top-level suites; describe blocks nest with a line.
    const xml = `<testsuites name="bun test" tests="4" failures="1">
  <testsuite name="src/a.test.ts" file="src/a.test.ts" tests="2" assertions="2" failures="0" skipped="0" time="0.1" hostname="h">
    <testsuite name="group" file="src/a.test.ts" line="3" tests="2" failures="0" skipped="0" time="0" hostname="h">
  </testsuite>
  <testsuite name="./src/b.test.ts" file="./src/b.test.ts" tests="1" failures="0" skipped="1" time="0" hostname="h">
  <testsuite name="src/c.test.ts" file="src/c.test.ts" tests="1" failures="1" skipped="0" time="0" hostname="h">
  <testsuite name="src/d.test.ts" file="src/d.test.ts" tests="1" failures="0" errors="2" time="0" hostname="h">
</testsuites>`;
    // b skipped its only case: it proves nothing.
    expect(junitPasses(xml)).toEqual(["src/a.test.ts"]);
    expect(junitFailures(xml)).toEqual(["src/c.test.ts", "src/d.test.ts"]);
    expect(junitPasses("")).toEqual([]);
  });
});

test("the runner gives a job the time limit it sets, and ten minutes otherwise", async () => {
  const app = JOBS.find((job) => job.name === "app")!;
  const dir = mkdtempSync(join(tmpdir(), "hoorse-ci-limit-"));
  using _removal = removeAfter(dir);
  using timer = spyOn(globalThis, "setTimeout");
  // Only what runJob reads of a run: where it logs and records the job's temp directory.
  const run = fakeRun({ out: dir, record: dir, tree: dir, full: false });
  const limits = async (job: typeof app) => {
    timer.mockClear();
    await runJob(run, job, async () => {});
    // The job's deadline is the one timer of a minute or more that runJob arms.
    return timer.mock.calls.map(([, ms]) => Number(ms)).filter((ms) => ms >= 60_000);
  };
  expect(await limits(app)).toEqual([60 * 60_000]);
  expect(await limits({ ...app, minutes: undefined })).toEqual([10 * 60_000]);
});

test("a rerun repeats only the steps that did not pass", async () => {
  const job = (name: string) => JOBS.find((each) => each.name === name)!;
  /** The steps gateJob runs for a job after a failure that left these steps passed. */
  const stepsRun = async (name: string, passed: readonly string[]) => {
    const ran: string[] = [];
    // Only what gateJob reads of a job run; a step only records its label.
    const j = fakeJobRun({
      job: job(name),
      run: fakeRun({ tree: tmpdir(), out: tmpdir() }),
      prior: Object.fromEntries(passed.map((label) => [label, []])),
      step: async (label) => ran.push(label) > 0,
    });
    await gateJob(j);
    return ran;
  };
  // Steps that hand nothing on still pass once.
  expect(await stepsRun("checks", ["typecheck", "lint"])).toEqual([
    "knip",
    "plugin typecheck",
    "plugin lint",
  ]);
  expect(await stepsRun("app", ["app check", "app build"])).toEqual([
    "app tests",
    "app script tests",
  ]);
  // The release build runs after the lanes that hold the sweep and the script checks.
  expect(await stepsRun("app", [])).toEqual([
    "app tests",
    "app check",
    "app script tests",
    "app build",
  ]);
});

test("a job's lanes name its steps at most once, the lanes run side by side, the rest after them", async () => {
  for (const job of JOBS.filter((each) => each.lanes)) {
    const named = job.lanes!.flat();
    expect(new Set(named).size, job.name).toBe(named.length);
    for (const label of named)
      expect(
        job.steps.map(([l]) => l),
        job.name,
      ).toContain(label);
  }
  // The release build swaps nsh.json for Trustme's: it must not run beside the sweep or the script checks.
  const app = JOBS.find((each) => each.name === "app")!;
  expect(app.lanes!.flat()).not.toContain("app build");
  // The steps of different lanes are in flight together, the steps of one lane one after another.
  const job = JOBS.find((each) => each.name === "checks")!;
  const started: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const j = fakeJobRun({
    job,
    run: fakeRun({ tree: tmpdir(), out: tmpdir() }),
    step: async (label) => {
      started.push(label);
      await held;
      return true;
    },
  });
  const done = gateJob(j);
  await Bun.sleep(0);
  expect(started).toEqual(["knip", "typecheck"]);
  release();
  await done;
  expect(started).toEqual(["knip", "typecheck", "lint", "plugin typecheck", "plugin lint"]);
});

test("a test-only change gives its changed tests only to the steps that run tests", async () => {
  const job = (name: string) => JOBS.find((each) => each.name === name)!;
  /** The commands gateJob runs for a job narrowed to these changed test files. */
  const commandsRun = async (narrowed: (typeof JOBS)[number], files: string[]) => {
    const ran: string[] = [];
    const out = mkdtempSync(join(tmpdir(), "hoorse-ci-narrow-"));
    roots.push(out);
    writeFileSync(join(out, `${narrowed.name}.log`), "");
    // Only what gateJob reads of a job run; a step only records its command.
    const j = fakeJobRun({
      job: narrowed,
      run: fakeRun({ tree: tmpdir(), out }),
      tmp: tmpdir(),
      since: { base: "base", files },
      step: async (_label, command) => ran.push(command) > 0,
    });
    await gateJob(j);
    return ran;
  };
  // The app's steps take no test path: an app test reruns them whole. A test outside
  // packages/app leaves the steps out, as the job passed on these sources.
  const app = job("app");
  const ranApp = await commandsRun(app, ["packages/app/src/sidebar/host-adapter.test.tsx"]);
  expect(ranApp).toContain("nsh check");
  expect(ranApp).toContain("bun scripts/check-release-bundle.mjs");
  expect(ranApp).toContain("sh scripts/test-headless.sh");
  const ranElsewhere = await commandsRun(app, ["packages/protocol/src/messages.test.ts"]);
  expect(ranElsewhere).toEqual([]);
  // A root-directory step's directory is the whole tree: a changed root test file reruns it.
  expect(await commandsRun(job("harness"), ["test-utils/opencode.test.ts"])).toContain(
    "bun check -i -p tsconfig.harness.json",
  );
});

test("nsh check reuses a cached green by content key, and any red deletes it", async () => {
  const root = mkdtempSync(join(tmpdir(), "hoorse-stage-"));
  roots.push(root);
  write(root, {
    "packages/app/nsh.json": '{"name":"app"}\n',
    "packages/app/src/a.ts": "export const a = 1;\n",
    "packages/protocol/src/x.ts": "export const x = 1;\n",
  });
  const nshVersion = "nsh 0.9.0 (aaaaaaa nightly 2026-12-14)";
  const env = {
    PATH: process.env.PATH ?? "",
    HOORSE_CACHE_DIR: join(root, ".cache"),
    HOORSE_TEST_CACHE_DIR: join(root, ".cache"),
    HOORSE_TEST_RESULTS_SHARED: "off",
  };
  const key = await stageKey("nsh check", root, { nshVersion, env });
  let result = true;
  let calls = 0;
  const logs: string[] = [];
  const j = fakeJobRun({
    run: fakeRun({ sha: "sha-one", tree: root, nsh: nshVersion, noCache: false }),
    env,
    write: (line) => logs.push(line) > 0,
    step: async () => {
      calls++;
      return result;
    },
  });
  const step = () => nshCheckStep(j, "app check", "packages/app", 1, {});
  expect(await step()).toBe(true);
  expect([calls, readStage("nsh check", key, env)?.sha]).toEqual([1, "sha-one"]);
  logs.length = 0;
  // Same content: cached, step not called, and the log names the green SHA.
  expect(await step()).toBe(true);
  expect(calls).toBe(1);
  expect(logs.join("\n")).toContain("cached (green at sha-one");
  // --no-cache runs it; a red deletes the green for the same key.
  j.run.noCache = true;
  result = false;
  expect(await step()).toBe(false);
  expect(calls).toBe(2);
  expect(readStage("nsh check", key, env)).toBeUndefined();
  // Green again is recorded and reused once --no-cache is off.
  result = true;
  expect(await step()).toBe(true);
  expect(calls).toBe(3);
  expect(readStage("nsh check", key, env)?.sha).toBe("sha-one");
  j.run.noCache = false;
  result = false;
  expect(await step()).toBe(true);
  expect(calls).toBe(3);
});

// Without nsh the install has no app types to generate, and skips the step.
const nshFound = commandOutput([join(TOOL_DIRS.nsh, "nsh"), "--version"]) !== undefined;

test.skipIf(!nshFound)(
  "the install generates the app's types on a fresh tree whose nsh check is green in the cache",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hoorse-install-"));
    roots.push(root);
    write(root, {
      "packages/app/nsh.json": '{"name":"app"}\n',
      "packages/app/src/a.ts": "export const a = 1;\n",
      "packages/protocol/src/x.ts": "export const x = 1;\n",
    });
    const tmp = join(root, ".tmp");
    mkdirSync(tmp);
    const nshVersion = "nsh 0.9.0 (aaaaaaa nightly 2026-12-14)";
    const env = {
      PATH: tmp,
      HOORSE_CACHE_DIR: join(root, ".cache"),
      HOORSE_TEST_CACHE_DIR: join(root, ".cache"),
      HOORSE_TEST_RESULTS_SHARED: "off",
    };
    // An earlier commit with the same app sources went green: the key this tree reads.
    const key = await stageKey("nsh check", root, { nshVersion, env });
    recordStage("nsh check", { key, sha: "sha-earlier", ms: 1 }, env);
    const generated = join(root, "packages/app/.nsh/tsconfig.json");
    // Only what install reads of a job run; a step leaves what its command would.
    const j = fakeJobRun({
      tmp,
      env,
      run: fakeRun({ sha: "sha-now", tree: root, nsh: nshVersion, noCache: false }),
      task: async (_label, body) => body(),
      step: async (_label, command) => {
        if (command === "nsh check") {
          mkdirSync(dirname(generated), { recursive: true });
          writeFileSync(generated, "{}\n");
        }
        if (command.startsWith("bun test-utils/opencode-binary.ts"))
          writeFileSync(join(tmp, "opencode.env"), "OPENCODE_BIN=/opencode\n");
        return true;
      },
    });
    await install(j);
    // knip, in the checks job, resolves the app's nsh imports through the generated tsconfig.
    expect(existsSync(generated)).toBe(true);
    expect(j.run.opencode).toEqual({ OPENCODE_BIN: "/opencode" });
  },
);

test.skipIf(!nshFound)(
  "a fresh tree with the app sources of an earlier one restores its generated types instead of running nsh check",
  async () => {
    const cache = mkdtempSync(join(tmpdir(), "hoorse-types-"));
    roots.push(cache);
    const nshVersion = "nsh 0.9.0 (aaaaaaa nightly 2026-12-14)";
    const sources = {
      "packages/app/nsh.json": '{"name":"app"}\n',
      "packages/app/src/a.ts": "export const a = 1;\n",
      "packages/protocol/src/x.ts": "export const x = 1;\n",
    };
    const fresh = async (name: string, noCache = false) => {
      const root = join(cache, name);
      write(root, sources);
      const tmp = join(root, ".tmp");
      mkdirSync(tmp);
      const env = {
        PATH: tmp,
        HOORSE_CACHE_DIR: join(cache, ".cache"),
        HOORSE_TEST_CACHE_DIR: join(cache, ".cache"),
        HOORSE_TEST_RESULTS_SHARED: "off",
      };
      const checks: string[] = [];
      const j = fakeJobRun({
        tmp,
        env,
        run: fakeRun({ sha: name, tree: root, nsh: nshVersion, noCache }),
        task: async (_label, body) => body(),
        step: async (_label, command) => {
          if (command === "nsh check") {
            checks.push(name);
            mkdirSync(join(root, "packages/app/.nsh/types"), { recursive: true });
            writeFileSync(join(root, "packages/app/.nsh/tsconfig.json"), "{}\n");
            writeFileSync(
              join(root, "packages/app/.nsh/types/nsh.d.ts"),
              "declare const nsh: 1;\n",
            );
          }
          if (command.startsWith("bun test-utils/opencode-binary.ts"))
            writeFileSync(join(tmp, "opencode.env"), "OPENCODE_BIN=/opencode\n");
          return true;
        },
      });
      await install(j);
      return { root, checks };
    };
    expect((await fresh("one")).checks).toEqual(["one"]);
    const second = await fresh("two");
    expect(second.checks).toEqual([]);
    expect(readFileSync(join(second.root, "packages/app/.nsh/types/nsh.d.ts"), "utf8")).toContain(
      "declare const nsh",
    );
    expect(existsSync(join(second.root, "packages/app/.nsh/tsconfig.json"))).toBe(true);
    // --no-cache runs the check again; a changed app source is another key.
    expect((await fresh("three", true)).checks).toEqual(["three"]);
    sources["packages/app/src/a.ts"] = "export const a = 2;\n";
    expect((await fresh("four")).checks).toEqual(["four"]);
  },
);

test("the scrub step skips, saying so, where there is no private patterns file", () => {
  const run = Bun.spawnSync(["sh", join(import.meta.dirname, "ci-scrub.sh")], {
    env: {
      PATH: process.env.PATH!,
      HOME: "/nonexistent",
      HOORSE_SCRUB_PRIVATE: "/nonexistent/scrub-private.txt",
    },
  });
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toContain("skipped");
});

// The guard itself needs gitleaks, which the owner's Macs have and GitHub's scrub-guard job installs.
test.skipIf(!Bun.which("gitleaks") && !existsSync("/opt/homebrew/bin/gitleaks"))(
  "the scrub step fails the gate on a commit that adds a name from the private patterns",
  () => {
    const root = mkdtempSync(join(tmpdir(), "hoorse-scrub-"));
    roots.push(root);
    const hooks = join(import.meta.dirname, "..", ".githooks");
    write(root, {
      ".githooks/scrub-patterns.txt": readFileSync(join(hooks, "scrub-patterns.txt"), "utf8"),
      ".githooks/scrub-guard.sh": readFileSync(join(hooks, "scrub-guard.sh"), "utf8"),
      "notes.md": "nothing here\n",
    });
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], {
        cwd: root,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    git("init", "-q");
    git("add", "-A");
    git(...who, "commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    write(root, { "notes.md": "the build box is named quokka-private\n" });
    git("add", "-A");
    git(...who, "commit", "-q", "-m", "leak");
    const head = git("rev-parse", "HEAD");
    const private_ = join(root, "private.txt");
    writeFileSync(private_, "quokka-private\n");
    const scrub = (sha: string) =>
      Bun.spawnSync(["sh", join(import.meta.dirname, "ci-scrub.sh")], {
        cwd: root,
        env: {
          ...env,
          HOORSE_SCRUB_PRIVATE: private_,
          HOORSE_CI_SHA: sha,
          HOORSE_CI_GIT_DIR: join(root, ".git"),
        },
        stdout: "pipe",
        stderr: "pipe",
      });
    // With no remote ref the range is the whole history up to the commit.
    expect(scrub(base).exitCode).toBe(0);
    const leaked = scrub(head);
    expect(leaked.exitCode).toBe(1);
    expect(leaked.stderr.toString()).toContain("quokka-private");
  },
  60_000,
);
