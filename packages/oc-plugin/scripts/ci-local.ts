// usage: bun scripts/ci-local.ts [--full] [--force] [--keep] [--only <job>,...] [<commit-ish>]
//        bun scripts/ci-local.ts --jobs [<commit-ish>]

import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  gateJobs,
  inputKeys,
  isDocsOnly,
  planJobs,
  selectJobs,
  treeEntries,
  type GateJob,
} from "./ci-jobs";
import {
  HOLDER,
  PROTOCOL,
  REFUSED,
  clearRun,
  describe,
  forgetRuns,
  guard,
  openRun,
  reapRun,
  recoverRuns,
} from "./ci-local-guard";
import { JobRun, runSlots, SIGNALS, SYSTEM_PATH } from "./ci-runtime";

const BUN_VERSION = "1.4.4";
const BUN_RELEASE = `https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}`;
// bun-darwin-aarch64.zip in https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/SHASUMS256.txt
const BUN_SHA256 = "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510";
const CACHE = join(homedir(), ".cache/oi-ci");
const STATE = join(homedir(), ".local/state/oi-ci");
const LOCK = join(CACHE, "gate.lock");
/** Run records, beside the lock: no run starts until an earlier one is confirmed stopped. */
const RUNS = join(CACHE, "runs");
const CPU_SLOTS = 4;
const TOOL_ENV = { PATH: SYSTEM_PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

interface RunOptions {
  sha: string;
  common: string;
  keep: boolean;
  force: boolean;
  full: boolean;
  list: boolean;
  only?: string[];
  /** The fd every step guardian holds open until its group is gone; the run lock waits for it. */
  join?: number;
  /** The run's record (ci-local-guard.ts) and its protocol, which hold() passes to --run. */
  record?: string;
  protocol?: number;
}

type Status = "pass" | "fail" | "timeout" | "reused" | "interrupted";
interface JobResult {
  status: Status;
  detail: string;
  wall?: number;
  cpu?: number;
}
interface RecordFile {
  sha: string;
  run: string;
  status: Status;
}

const note = (message: string) =>
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
function duration(seconds: number) {
  const wall = Math.round(seconds);
  return `${Math.floor(wall / 60)}m${String(wall % 60).padStart(2, "0")}s`;
}

function capture(command: string[]) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, { env: TOOL_ENV });
  if (exitCode !== 0)
    throw new Error(`${command.join(" ")}: ${stderr.toString().trim() || `exit ${exitCode}`}`);
  return stdout.toString();
}

const git = (args: string[]) =>
  capture(["/usr/bin/git", "-c", "core.hooksPath=/dev/null", ...args]);
const inRepo = (common: string, ...args: string[]) => git([`--git-dir=${common}`, ...args]);

async function ensureBun(signal: AbortSignal) {
  const tools = join(CACHE, "tools");
  const dir = join(tools, `bun-${BUN_VERSION}`);
  const bin = join(dir, "bun");
  if (!existsSync(bin)) {
    note(`installing Bun ${BUN_VERSION} into ${dir}`);
    mkdirSync(tools, { recursive: true, mode: 0o700 });
    const stage = mkdtempSync(join(tools, ".stage."));
    try {
      const response = await fetch(`${BUN_RELEASE}/bun-darwin-aarch64.zip`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      });
      if (!response.ok) throw new Error(`Bun download: HTTP ${response.status}`);
      const archive = new Uint8Array(await response.arrayBuffer());
      if (new Bun.CryptoHasher("sha256").update(archive).digest("hex") !== BUN_SHA256)
        throw new Error("Bun archive checksum mismatch");
      const zip = join(stage, "bun.zip");
      writeFileSync(zip, archive);
      capture(["/usr/bin/unzip", "-q", zip, "-d", stage]);
      const extracted = join(stage, "bun-darwin-aarch64");
      symlinkSync("bun", join(extracted, "bunx"));
      renameSync(extracted, dir);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  if (capture([bin, "--version"]).trim() !== BUN_VERSION)
    throw new Error(`Expected Bun ${BUN_VERSION} at ${bin}`);
  return bin;
}

function addTree(common: string, root: string, name: string, sha: string) {
  const tree = join(root, name);
  inRepo(common, "worktree", "add", "--detach", "--quiet", tree, sha);
  return tree;
}

function removeTree(common: string, tree: string) {
  inRepo(common, "worktree", "remove", "--force", tree);
}

async function runSteps(j: JobRun, job: GateJob, paths: readonly string[]) {
  const bun = [j.bun, "--no-env-file"];
  // The private Git dependency uses the login user's macOS HTTPS helper. Only the frozen
  // install can use it, and only for this repository; every fixture retains its scrubbed Git env.
  const gitAuth = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.https://github.com/ragokan/cc-proxy.git.helper",
    GIT_CONFIG_VALUE_0: '!HOME="$OI_CI_GIT_HOME" /usr/bin/git credential-osxkeychain',
    OI_CI_GIT_HOME: homedir(),
  };
  if (
    !(await j.step(
      "dependencies",
      [...bun, "install", "--frozen-lockfile", "--ignore-scripts"],
      gitAuth,
    ))
  )
    return;
  // The install runs no scripts, so emit the validators (aot/, gitignored) that typecheck and the
  // tests import before either runs.
  if (!(await j.step("aot", [...bun, "run", "aot"]))) return;
  if (job.name === "checks") {
    const code = paths.filter((p) => !isDocsOnly(p));
    const lint = code.filter((p) => /\.[cm]?[jt]sx?$/i.test(p)).map((p) => `./${p}`);
    const format = code
      .filter((p) => /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|toml|css|html|mdx?)$/i.test(p))
      .map((p) => `./${p}`);
    await j.step("typecheck", [...bun, "run", "typecheck"]);
    await j.step("lint", [...bun, "run", "lint", ...lint]);
    await j.step("format", [...bun, "run", "format:check", ...format]);
  } else if (job.tier === "fast" || (await j.testedOpenCode())) {
    await j.tests(job.files);
  }
}

/**
 * Nothing the job started outlives it: its guardians stopped their groups, and this stops what it
 * registered (ci-registry.ts). Its directories go once that is confirmed; what is not confirmed
 * gone stays, with them, in the run's record.
 */
async function settleJob(
  options: RunOptions,
  j: JobRun | undefined,
  tree: string | undefined,
  errors: string[],
) {
  const left = await j?.reap().catch((error: unknown) => [String(error)]);
  if (left?.length) return void errors.push(`not confirmed gone: ${left.join("; ")}`);
  for (const cleanup of [
    () => j?.close(),
    () => {
      if (tree && !options.keep) removeTree(options.common, tree);
    },
  ]) {
    try {
      cleanup();
    } catch (error) {
      errors.push(String(error));
    }
  }
}

async function runJob(
  options: RunOptions,
  root: string,
  out: string,
  job: GateJob,
  bun: string,
  paths: string[],
  interrupted: AbortSignal,
): Promise<JobResult> {
  const started = performance.now();
  const deadline = AbortSignal.timeout(job.minutes * 60_000);
  const signal = AbortSignal.any([deadline, interrupted]);
  const fd = openSync(join(out, `${job.name}.log`), "w");
  let tree: string | undefined;
  let j: JobRun | undefined;
  const errors: string[] = [];
  note(`${job.name}: started`);
  try {
    tree = addTree(options.common, root, job.name, options.sha);
    j = new JobRun(tree, bun, fd, signal, CACHE, options.join, options.record);
    // hold() reaps what a killed orchestrator's jobs leave in their temp directories.
    appendFileSync(join(options.record!, "temps"), `${j.tmp}\n`);
    if (Bun.which("claude", { PATH: j.env.PATH }))
      throw new Error("A real provider CLI is on the CI PATH");
    await runSteps(j, job, paths);
  } catch (error) {
    errors.push(String(error));
  } finally {
    await settleJob(options, j, tree, errors);
    closeSync(fd);
  }
  const wall = (performance.now() - started) / 1000;
  const failed = [...(j?.failed ?? []), ...errors];
  const where = j?.current ?? "setup";
  let status: Status = failed.length ? "fail" : "pass";
  if (deadline.aborted) status = "timeout";
  if (interrupted.aborted) status = "interrupted";
  if (status === "interrupted") failed.unshift(`interrupted in ${where}`);
  if (status === "timeout") failed.unshift(`timed out after ${job.minutes} min in ${where}`);
  note(`${job.name}: ${status} in ${duration(wall)}`);
  return { status, wall, cpu: j?.cpu, detail: failed.join("; ") };
}

function writeAtomic(path: string, value: string) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, value);
  renameSync(temp, path);
}

function summarize(
  options: RunOptions,
  out: string,
  started: Date,
  rows: Map<string, JobResult>,
  interrupted: boolean,
) {
  let mode = options.full ? "full" : "fast";
  if (options.only) mode = "only";
  const wall = (Date.now() - started.getTime()) / 1000;
  let result = "pass";
  if ([...rows.values()].some(({ status }) => status !== "pass" && status !== "reused"))
    result = "fail";
  if (interrupted) result = "interrupted";
  const lines = [
    `opencode-improved CI (${mode}) on ${options.sha}`,
    `started ${started.toISOString()}, finished ${new Date().toISOString()}, wall ${duration(wall)}`,
    "",
    `${"job".padEnd(16)} ${"result".padEnd(11)} ${"wall".padStart(7)} ${"CPU-s".padStart(6)}  notes`,
    ...Array.from(rows, ([name, row]) =>
      `${name.padEnd(16)} ${row.status.padEnd(11)} ${(row.wall === undefined ? "-" : duration(row.wall)).padStart(7)} ${(row.cpu?.toFixed(2) ?? "-").padStart(6)}  ${row.detail}`.trimEnd(),
    ),
    "",
    `result: ${result}`,
    "",
  ];
  const summary = lines.join("\n");
  writeAtomic(join(out, "summary.txt"), summary);
  writeAtomic(join(out, "result"), `${result}\n`);
  if (!options.only && !interrupted) {
    const suffix = options.full ? "-full" : "";
    writeAtomic(join(dirname(out), `summary${suffix}.txt`), summary);
    writeAtomic(join(dirname(out), `result${suffix}`), `${result}\n`);
  }
  console.log(
    `\n${summary}ci-local: ${options.sha.slice(0, 12)} ${mode}: ${result} in ${duration(wall)}; ${join(out, "summary.txt")}`,
  );
  if (interrupted) return 130;
  return result === "pass" ? 0 : 1;
}

async function orchestrate(options: RunOptions) {
  const controller = new AbortController();
  const onSignal = () => controller.abort(new Error("interrupted"));
  for (const signal of SIGNALS) process.on(signal, onSignal);
  try {
    const started = new Date();
    const root = dirname(dirname(import.meta.dirname));
    const entries = treeEntries(
      inRepo(options.common, "ls-tree", "-rz", "--full-tree", options.sha),
    );
    const paths = entries.map(({ path }) => path);
    const timings: Record<string, number> = await Bun.file(
      join(import.meta.dirname, "../test-utils/ci-timings.json"),
    ).json();
    const jobs = gateJobs(paths, timings);
    if (options.list) {
      for (const job of jobs)
        console.log([job.name, job.minutes, job.tier, ...job.files].join(" "));
      return 0;
    }
    const selected = selectJobs(jobs, options.full, options.only);
    const macOS = capture(["/usr/bin/sw_vers", "-productVersion"]).trim();
    const keys = inputKeys(
      selected,
      entries,
      `bun-${BUN_VERSION}-${BUN_SHA256}/darwin-arm64-${macOS}`,
    );
    const recordPath = (job: GateJob) =>
      join(STATE, "inputs", keys.get(job.name)!, `${job.name}.json`);
    const plan = planJobs(selected, options.force, (job) => {
      const path = recordPath(job);
      if (!existsSync(path)) return undefined;
      const record: RecordFile = JSON.parse(readFileSync(path, "utf8"));
      return record.status === "pass" ? record : undefined;
    });

    const commit = join(STATE, options.sha);
    mkdirSync(commit, { recursive: true, mode: 0o700 });
    const out = mkdtempSync(join(commit, `${started.toISOString().replace(/[:.]/g, "-")}-`));
    writeAtomic(join(commit, "commit"), `${options.sha}\n`);
    writeFileSync(join(out, "commit"), `${options.sha}\n`);
    note(
      `CI ${options.sha.slice(0, 12)}: ${plan.run.map((job) => job.name).join(" ") || "nothing to run"}`,
    );
    note(`logs: ${out}`);

    const results = new Map<string, JobResult>();
    if (plan.run.length) {
      try {
        const bun = await ensureBun(controller.signal);
        await runSlots(plan.run, CPU_SLOTS, async (job) => {
          if (controller.signal.aborted) return;
          const row = await runJob(options, root, out, job, bun, paths, controller.signal);
          if (row.status !== "interrupted") {
            const path = recordPath(job);
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
            writeAtomic(
              path,
              JSON.stringify({
                sha: options.sha,
                run: out,
                status: row.status,
              } satisfies RecordFile),
            );
          }
          results.set(job.name, row);
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          const missing = plan.run.filter(({ name }) => !results.has(name));
          missing.forEach(({ name }) =>
            results.set(name, { status: "fail", detail: String(error) }),
          );
        }
      }
    }
    const rows = new Map(
      selected.map((job): [string, JobResult] => {
        const from = plan.reused.get(job.name);
        return [
          job.name,
          results.get(job.name) ??
            (from
              ? { status: "reused", detail: `reused from ${from.sha}` }
              : { status: "interrupted", detail: "not started" }),
        ];
      }),
    );
    return summarize(options, out, started, rows, controller.signal.aborted);
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
}

async function launch(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      full: { type: "boolean" },
      keep: { type: "boolean" },
      force: { type: "boolean" },
      only: { type: "string" },
      jobs: { type: "boolean" },
      "clear-run-records": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      readFileSync(import.meta.path, "utf8")
        .split("\n")
        .slice(0, 2)
        .map((line) => line.slice(3))
        .join("\n"),
    );
    return 0;
  }
  // Manual recovery: forget the records of runs whose processes could not be confirmed stopped.
  if (values["clear-run-records"]) {
    for (const entry of forgetRuns(RUNS)) console.log(entry);
    return 0;
  }
  if (positionals.length > 1) throw new Error("one commit at a time");
  if (values.only !== undefined && values.only.split(",").some((name) => !name))
    throw new Error("--only needs a job list (see --jobs)");
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("CI requires Apple Silicon macOS");
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  const sha = git([
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${positionals[0] ?? "HEAD"}^{commit}`,
  ]).trim();
  const options: RunOptions = {
    sha,
    common,
    full: !!values.full,
    keep: !!values.keep,
    force: !!values.force,
    list: !!values.jobs,
    only: values.only?.split(","),
  };

  mkdirSync(CACHE, { recursive: true, mode: 0o700 });
  // One run at a time: lockf holds the lock while hold() lives, and hold() outlives every job of the
  // run. Its stdin is this process's lifetime, so the run stops when the launcher dies.
  const held = [LOCK, process.execPath, "--no-env-file", import.meta.path, "--hold"];
  const locked = () =>
    Bun.spawn(["/usr/bin/lockf", "-ks", "-t", "0", ...held, JSON.stringify(options)], {
      env: { ...TOOL_ENV, HOME: homedir() },
      stdio: ["pipe", "inherit", "inherit"],
      detached: true,
    });
  let holder: ReturnType<typeof locked> | undefined;
  let cancelled = false;
  const stop = () => {
    cancelled = true;
    void holder?.stdin.end();
  };
  for (const signal of SIGNALS) process.on(signal, stop);
  try {
    // lockf exits 75 (EX_TEMPFAIL), without starting hold(), while another run holds the lock. A
    // waiting lockf would start the run even after a cancel, so this polls.
    for (let tries = 0; ; tries++) {
      if (tries) await Bun.sleep(2000);
      if (cancelled) return 130;
      holder = locked();
      const code = await holder.exited;
      // hold() refused: an earlier run's processes are not confirmed gone. The gate is busy.
      if (code === REFUSED) return 75;
      if (code !== 75) return code;
      if (!tries) note(`waiting for the CI run that holds ${LOCK}`);
    }
  } finally {
    for (const signal of SIGNALS) process.off(signal, stop);
  }
}

/** Refuses to start beside an earlier run's processes that are not confirmed gone. */
function refuse(stuck: readonly string[]) {
  console.error(
    "ci-local: an earlier run's processes are not confirmed gone; no run starts beside:",
  );
  for (const entry of stuck) console.error(`  ${entry}`);
  console.error(
    "ci-local: `bun scripts/ci-local.ts --clear-run-records` forgets them without stopping them",
  );
  return REFUSED;
}

/**
 * `--hold`, under the run lock: settles what earlier runs left, writes this run's record, checks the
 * commit out and guards its orchestrator. It returns, and lockf releases the lock, once the
 * orchestrator and every step guardian are gone, also when the launcher (stdin) or the orchestrator
 * was killed; it clears the record only once everything the run registered is confirmed gone.
 */
async function hold(options: RunOptions) {
  const trees = join(CACHE, "trees");
  // A recovered run's trees go with its record, unless it was kept.
  const tidy = (record: string) => {
    const root = existsSync(join(record, "root")) ? readFileSync(join(record, "root"), "utf8") : "";
    if (!root.startsWith(`${trees}/`)) return;
    rmSync(root, { recursive: true, force: true });
    inRepo(options.common, "worktree", "prune");
  };
  const { busy, stuck } = await recoverRuns(RUNS, { tidy });
  // That run lost its lockf but goes on: the launcher waits for it as for the lock.
  if (busy) return 75;
  if (stuck.length) return refuse(stuck);
  const theirs = capture([
    "git",
    `--git-dir=${options.common}`,
    "show",
    `${options.sha}:scripts/ci-local-guard.ts`,
  ]);
  if (!theirs.includes(`export const PROTOCOL = ${PROTOCOL};`))
    throw new Error(
      `${options.sha.slice(0, 12)} predates the run-record protocol: run its own scripts/ci-local.ts`,
    );
  const record = openRun(RUNS);
  mkdirSync(trees, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(trees, `${options.sha.slice(0, 12)}-`));
  if (!options.keep) writeFileSync(join(record, "root"), root);
  const code = await orchestrated(options, root, record).catch((error: unknown) => error);
  // What the run registered and a killed orchestrator left running: the lock waits until it is
  // gone. Someone else's process using a tree or a job's temp directory is only reported.
  const temps = existsSync(join(record, "temps"))
    ? readFileSync(join(record, "temps"), "utf8").split("\n").filter(existsSync)
    : [];
  const dirs = [root, ...temps].map((dir) => realpathSync(dir));
  const { left, strangers, clean } = await reapRun(record, dirs);
  for (const stranger of strangers) note(`left running, not the run's: ${stranger}`);
  if (typeof code !== "number") throw code;
  if (!clean) {
    // Never cleared: the next run recovers the record before it starts.
    const what = describe(left).join("; ") || "a registry or the process list could not be read";
    note(`not confirmed gone, kept in ${record}: ${what}`);
    return code || 1;
  }
  // Also the job trees a killed orchestrator left behind.
  if (options.keep && !options.list) note(`kept the trees under ${root}`);
  else {
    rmSync(root, { recursive: true, force: true });
    inRepo(options.common, "worktree", "prune");
  }
  clearRun(record);
  return code;
}

/** Checks the commit out and guards its orchestrator, registered in the run's record. */
async function orchestrated(options: RunOptions, root: string, record: string) {
  const script = join(addTree(options.common, root, "gate", options.sha), "scripts/ci-local.ts");
  process.chdir(CACHE);
  // Thirty seconds to stop: the orchestrator stops its jobs (up to ten) and writes the summary.
  const run = JSON.stringify({ ...options, join: 3, record, protocol: PROTOCOL });
  const argv = [process.execPath, "--no-env-file", script, "--run", run];
  return await guard(argv, true, 30, join(record, HOLDER));
}

/** --run only under hold(): with the lock and a run record this runner's protocol writes. */
function admitted(options: RunOptions) {
  if (options.protocol !== PROTOCOL || !options.record)
    throw new Error(
      `--run starts from scripts/ci-local.ts, under its lock and run record (protocol ${PROTOCOL})`,
    );
  return options;
}

if (import.meta.main) {
  const [first, ...rest] = process.argv.slice(2);
  try {
    const options = () => JSON.parse(rest[0]!) as RunOptions;
    if (first === "--run") process.exitCode = await orchestrate(admitted(options()));
    else if (first === "--hold") process.exitCode = await hold(options());
    else process.exitCode = await launch(process.argv.slice(2));
  } catch (error) {
    console.error(`ci-local: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
