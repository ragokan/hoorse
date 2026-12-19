// usage: bun scripts/cached.ts build-shared
//        bun scripts/cached.ts test <file>... [--files-from <list>] [-- <runner args>]
//
// The wrappers behind `bun run build:shared` and `t` (docs/caching.md#commands). A build
// runs its `:uncached` script in a heavy slot (scripts/heavy-slots.ts), from the caller's environment
// and with every argument. `t` runs test files as a CI job runs them, each in a heavy slot.

import * as fs from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { PLUGIN, ensureTools, jobEnv, pluginEnv } from "./ci-local";
import { admitAdvisory, readText } from "./heavy-slots";
import { junitPasses } from "./test-reports";

const log = (line: string) => console.error(line);

/** The signals a wrapper passes to its command, as `bun run` passes them to a script. */
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Runs argv and waits for it to exit, forwarding SIGINT, SIGTERM and SIGHUP to it: a signal to this
 * process's PID alone (a tool's timeout, `kill <pid>`) stops the work too, and whatever this process
 * holds (a heavy slot) is released only once its command is gone. Its exit code, 128 + n for a
 * signal, and the signal this process caught.
 */
async function spawnForwarding(
  argv: string[],
  cwd: string,
  env: Record<string, string | undefined>,
) {
  const child = Bun.spawn(argv, { cwd, env, stdio: ["inherit", "inherit", "inherit"] });
  let caught: NodeJS.Signals | undefined;
  const forward = (signal: NodeJS.Signals) => {
    caught ??= signal;
    child.kill(signal);
  };
  for (const signal of FORWARDED) process.on(signal, forward);
  try {
    const code = await child.exited;
    const by = child.signalCode;
    return {
      code: by ? 128 + (typeof by === "string" ? (constants.signals[by] ?? 0) : 0) : code,
      caught,
    };
  } finally {
    for (const signal of FORWARDED) process.off(signal, forward);
  }
}

/** Runs argv; after a forwarded signal, this process exits as its command did. */
async function run(
  argv: string[],
  cwd: string,
  env: Record<string, string | undefined> = process.env,
) {
  const { code, caught } = await spawnForwarding(argv, cwd, env);
  if (caught) process.exit(code || 128 + constants.signals[caught]);
  return code === 0;
}

/** Each wrapped build's script, and its label while it waits for a heavy slot. */
const BUILDS: Record<string, { script: string; label: string }> = {
  "build-shared": { script: "build:shared:uncached", label: "shared build" },
};

/**
 * A wrapped build: its script from the caller's environment and with every argument, in a heavy slot
 * that the commands it starts inherit (admit() sets HOORSE_HEAVY_ADMITTED). The script's code.
 */
async function build(command: string, args: readonly string[], cwd = process.cwd()) {
  const { script, label } = BUILDS[command];
  const slot = await admitAdvisory(label);
  try {
    const argv = [process.execPath, "run", script, ...args];
    return (await spawnForwarding(argv, cwd, process.env)).code;
  } finally {
    slot.release();
  }
}

// ---------------------------------------------------------------------------------------------
// bun run t

type Runner = "bun";

interface TestFile {
  /** Relative to the repository root. */
  file: string;
  runner: Runner;
  /** The package directory the runner starts in; "" for the root. */
  cwd: string;
}

/** The runner docs/testing.md#runners names for a test file, or undefined for none. */
export function classify(file: string): TestFile | undefined {
  const bun =
    /^(?:packages\/(?!app\/)([^/]+)\/|scripts\/|test-utils\/).*\.test\.[cm]?[jt]sx?$/.exec(file);
  if (bun) return { file, runner: "bun", cwd: bun[1] ? `packages/${bun[1]}` : "" };
  return undefined;
}

/** The named files, by repository path, with their runners; undefined after saying what is wrong. */
function testFiles(root: string, inputs: readonly string[]) {
  const resolved = inputs.map((input) => {
    const path = fs.existsSync(resolve(input)) ? resolve(input) : resolve(root, input);
    return relative(root, fs.existsSync(path) ? fs.realpathSync(path) : path);
  });
  const files = [...new Set(resolved)];
  const tests: TestFile[] = [];
  const unknown: string[] = [];
  for (const file of files) {
    const classified = classify(file);
    if (classified) tests.push(classified);
    else unknown.push(file);
  }
  if (files.length && !unknown.length) return { files, tests };
  log(`t: ${unknown.length ? `no runner for ${unknown.join(" ")}` : "name test files"}`);
  log(
    "t: Bun *.test.ts(x) files under packages/ (app tests run under nsh test), scripts/ and test-utils/",
  );
  return undefined;
}

const COMMAND: Record<Runner, string[]> = {
  bun: ["test", "--isolate"],
};

/** CI's Bun and Node, so a run here is CI's run; without them, this Bun and the caller's PATH. */
async function pinnedTools() {
  try {
    const dirs = await ensureTools((line) => log(`t: ${line}`));
    return { bun: join(dirs.bun, "bun") };
  } catch (error) {
    log(
      `t: CI's tools are unavailable (${error instanceof Error ? error.message : String(error)}); using Bun ${Bun.version}`,
    );
    return undefined;
  }
}

const TEST_ENV = /^(HOORSE_|BUN_TEST|TZ$)/;

/**
 * A CI job's environment (docs/testing.md#job-isolation) with the caller's test variables: CI=true, a
 * private home and temp directory, and CI's Node. Without CI's tools, the caller's
 * environment beneath it, with the caller's PATH.
 */
function testEnvironment(tmp: string, pinned: boolean) {
  const tests = Object.entries(process.env).filter(([name]) => TEST_ENV.test(name));
  const job = { ...Object.fromEntries(tests), ...jobEnv(tmp) };
  return pinned ? job : { ...process.env, ...job, PATH: process.env.PATH };
}

/**
 * Runs the files from env, each in a heavy slot. The files that did not pass: a file passes when
 * its report shows a case ran and none failed.
 */
type Tools = Awaited<ReturnType<typeof pinnedTools>>;

async function runFiles(
  root: string,
  tests: TestFile[],
  args: readonly string[],
  tmp: string,
  tools: Tools,
) {
  const bun = tools?.bun;
  const env = testEnvironment(tmp, !!bun);
  const runHeavy = async (label: string, argv: string[], cwd: string, own = {}) => {
    const slot = await admitAdvisory(label);
    try {
      return await run(argv, cwd, { ...env, ...own, HOORSE_HEAVY_ADMITTED: "1" });
    } finally {
      slot.release();
    }
  };
  const failed = new Set<string>();
  let n = 0;
  for (const t of tests) {
    const id = String(n++);
    const target = t.cwd ? relative(t.cwd, t.file) : t.file;
    const junit = join(tmp, `${id}.xml`);
    const argv = [bun ?? process.execPath, ...COMMAND[t.runner], `./${target}`];
    const ok = await runHeavy(
      t.file,
      [...argv, "--reporter=junit", `--reporter-outfile=${junit}`, ...args],
      join(root, t.cwd),
      t.cwd === PLUGIN ? pluginEnv(tmp, argv[0]) : {},
    );
    if (!ok || !junitPasses(readText(junit) ?? "").includes(target)) failed.add(t.file);
  }
  return failed;
}

/**
 * `bun run t`: test files run as a CI job runs them (runFiles()), from jobEnv() with the caller's test
 * variables and CI's Bun and Node. The NSH app's tests run under `nsh test` instead (packages/app).
 */
async function test(root: string, inputs: readonly string[], args: readonly string[]) {
  const named = testFiles(root, inputs);
  if (!named) return false;
  const { files, tests } = named;
  const tmp = fs.mkdtempSync(join(tmpdir(), "hoorse-t."));
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  // A forwarded signal ends the run through process.exit() (run()), past every finally.
  process.once("exit", cleanup);
  try {
    const tools = await pinnedTools();
    const failed = await runFiles(root, tests, args, tmp, tools);
    const listed = files.filter((file) => failed.has(file));
    const which = listed.length ? `; failed: ${listed.join(" ")}` : "";
    log(`t: ${files.length - listed.length} of ${files.length} passed${which}`);
    return listed.length === 0;
  } finally {
    cleanup();
  }
}

/** Test files named in a --files-from file (one per line), beside the other file arguments. */
function fileList(inputs: readonly string[]) {
  const files: string[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    if (input === "--files-from" || input.startsWith("--files-from=")) {
      const list = input === "--files-from" ? inputs[++i] : input.slice("--files-from=".length);
      if (!list) {
        log("t: --files-from needs a file");
        return undefined;
      }
      let text: string;
      try {
        text = fs.readFileSync(resolve(list), "utf8");
      } catch (error) {
        log(`t: cannot read ${list}: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
      files.push(...text.split(/\r?\n/).filter(Boolean));
    } else {
      files.push(input);
    }
  }
  return files;
}

/** `test`'s files and the runner's arguments, after a second `--`. */
export function parseArgs(argv: readonly string[]) {
  const args = [...argv];
  // `bun run t -- a.test.ts` drops the first `--`; a direct call may keep it.
  if (args[0] === "--") args.shift();
  const split = args.indexOf("--");
  return split < 0
    ? { files: args, runnerArgs: [] }
    : { files: args.slice(0, split), runnerArgs: args.slice(split + 1) };
}

/** The repository root, whatever repository an inherited GIT_DIR (git bisect run) names. */
function repositoryRoot() {
  const env = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined };
  const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { env, stderr: "ignore" });
  return top.stdout.toString().trim() || process.cwd();
}

if (import.meta.main) {
  const [command = "", ...args] = process.argv.slice(2);
  if (BUILDS[command]) process.exit(await build(command, args));
  if (command !== "test") {
    log(
      "usage: bun scripts/cached.ts build-shared [<args>] | test <file>... [--files-from <list>] [-- <runner args>]",
    );
    process.exit(1);
  }
  const { files, runnerArgs } = parseArgs(args);
  const inputs = fileList(files);
  if (!inputs) process.exit(1);
  process.exit((await test(repositoryRoot(), inputs, runnerArgs)) ? 0 : 1);
}
