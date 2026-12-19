import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FOUND,
  addRegistry,
  adoptGroups,
  guard as guardCommand,
  guarded,
  kill,
  openRun,
  reap,
  reapRun,
  recoverRuns,
} from "./ci-local-guard";
import {
  ciCommand,
  exists,
  registered,
  startedAt,
  type Identity,
} from "../packages/oc-plugin/test-utils/ci-registry";

// These tests start real processes and reap them; a loaded host can stretch a case past Bun's 5 s default.
setDefaultTimeout(60_000);

// A private synthetic run: a Git repository whose commit holds a fake orchestrator and this
// guardian, launched by the real ci-local.ts with a private HOME, so its lock, run records and
// checkouts are the fixture's own. Each fake step leaves a background child in its group and takes a
// second to exit after SIGTERM, so a lock released before the steps stopped shows. It also starts
// fixtures that detach into sessions of their own and ignore SIGTERM, and registers them
// (ci-registry.ts): one works in the checkout with an empty environment, one works in / but keeps a
// log open in the checkout, and a third goes through the real e2e wrapper (spawnTestProcess). A
// registered parent exits on SIGTERM and leaves a child of its own, in a session of its own, that
// ignores it: once launchd adopts the child, it is still the run's. Every process publishes its PID
// in a marker, written aside and renamed, and the test signals one only while its start time holds.
const root = fs.mkdtempSync(join(tmpdir(), "ci-guard-"));
const [repo, home, pids] = ["repo", "home", "pids"].map((name) => join(root, name));
const cache = join(home, ".cache/hoorse-ci");
const [lock, runs] = [join(cache, "gate.lock"), join(cache, "runs")];
const TIME_SCALE = "0.05";
process.env.HOORSE_CI_TIME_SCALE = TIME_SCALE;
const env = { HOME: home, PATH: process.env.PATH!, HOORSE_CI_TIME_SCALE: TIME_SCALE };
const mark = (name: string, pid = "$$") =>
  `echo ${pid} > ${pids}/.${name}-$$; /bin/mv ${pids}/.${name}-$$ ${pids}/${name}-$$`;
const setsid = "/usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV'";
const detach = (record: string, prefix = "") =>
  `${prefix}${setsid} /bin/sh -c 'trap "" TERM; ${record}; exec /bin/sleep 60' & register $!;`;
const fixtures = [
  'register() { echo "$1 $(LC_ALL=C /bin/ps -o lstart= -p $1)" >> "$CI_LOCAL_REGISTRY"; };',
  detach(`exec >"$PWD/fixture-$$.log"; cd /; ${mark("elsewhere")}`),
  detach(mark("cwd"), "/usr/bin/env -i "),
  `${setsid} ${process.execPath} scripts/parent.ts & register $!;`,
].join(" ");
// A fixture that loops until it is signalled outlives a run cut short (its runner SIGKILLed, a failed
// expectation, the gate's timeout): afterEach and afterAll never run, and it was found alive days later.
// Each therefore also ends once `base`, the directory its test removes, is gone, and after
// FIXTURE_LIFETIME seconds at the latest.
const FIXTURE_LIFETIME = 120;
const untilGone = (base: string) =>
  `n=0; while [ -d ${base} ] && [ $n -lt ${FIXTURE_LIFETIME * 10} ]; do sleep 0.1 & wait $!; n=$((n+1)); done`;
const untilGoneJs = (base: string) =>
  `for (const end = Date.now() + ${FIXTURE_LIFETIME * 1000}; fs.existsSync(${JSON.stringify(base)}) && Date.now() < end;) await Bun.sleep(100);
process.exit(0);`;
const parentFixture = (base: string, marks: string) => `import { spawn } from "node:child_process";
import * as fs from "node:fs";
fs.writeFileSync("${marks}/.parent-" + process.pid, String(process.pid));
fs.renameSync("${marks}/.parent-" + process.pid, "${marks}/parent-" + process.pid);
const orphan = "trap '' TERM; echo $$ > ${marks}/.orphan-$$; /bin/mv ${marks}/.orphan-$$ ${marks}/orphan-$$; exec /bin/sleep 60";
const detached = ["-MPOSIX", "-e", "POSIX::setsid(); exec @ARGV", "/bin/sh", "-c", orphan];
spawn("/usr/bin/perl", detached, { stdio: "ignore" });
${untilGoneJs(base)}
`;
const wrappedFixture = (base: string, marks: string) => `import * as fs from "node:fs";
import { spawnTestProcess } from ${JSON.stringify(fileURLToPath(import.meta.resolve("hoorse-oc-plugin/test-utils/opencode-process")))};
const fixture = "trap '' TERM; echo $$ > ${marks}/.wrapped-$$; /bin/mv ${marks}/.wrapped-$$ ${marks}/wrapped-$$; exec /bin/sleep 60";
const launch = { binary: "/bin/sh", args: ["-c", fixture], stdio: false };
await spawnTestProcess(launch, { env: { PATH: "/usr/bin:/bin" }, cwd: process.cwd() });
${untilGoneJs(base)}
`;
const [parent, wrapped] = [parentFixture(root, pids), wrappedFixture(root, pids)];
const step = `trap 'sleep 0.05; exit 143' TERM; sleep 60 & ${mark("bg", "$!")}; ${mark("step")}; ${fixtures} ${process.execPath} scripts/wrapped.ts & wait`;
// The job's temp directory and registry, in the run's record as the real orchestrator keeps them.
const orchestrator = `import * as fs from "node:fs";
import { join } from "node:path";
import { addRegistry, guarded } from "./ci-local-guard";
const { join: fd, record } = JSON.parse(process.argv[3]);
fs.writeFileSync("${pids}/.orchestrator-" + process.pid, String(process.pid));
fs.renameSync("${pids}/.orchestrator-" + process.pid, "${pids}/orchestrator-" + process.pid);
const tree = join(import.meta.dir, "..");
const job = fs.mkdtempSync("${root}/job.");
fs.appendFileSync(join(record, "temps"), job + "\\n");
fs.writeFileSync("${root}/job", job);
const env = { ...process.env, CI_LOCAL_REGISTRY: addRegistry(record, "job") };
const steps = [1, 2].map(() =>
  guarded(["sh", "-c", ${JSON.stringify(step)}], { join: fd, cwd: tree, env }),
);
process.on("SIGTERM", async () => {
  for (const step of steps) step.stdin.end();
  await Promise.all(steps.map((step) => step.exited));
  fs.writeFileSync("${pids}/stopped", "");
  process.exit(130);
});
await Promise.all(steps.map((step) => step.exited));
`;
let sha = "";
/** This test's processes, each stopped after it while its start time holds. */
let mine: Identity[] = [];

const git = (...args: string[]) =>
  Bun.spawnSync(["git", "-c", "user.name=ci", "-c", "user.email=ci@example.invalid", ...args], {
    cwd: repo,
    env,
  })
    .stdout.toString()
    .trim();
/** A positive PID with its start time, or a failed test. */
function own(pid: number) {
  const started = Number.isSafeInteger(pid) && pid > 1 ? startedAt(pid) : undefined;
  if (!started) throw new Error(`no live process ${pid}`);
  mine.push({ pid, started });
  return { pid, started };
}
const signal = (p: Identity, sig: NodeJS.Signals) =>
  startedAt(p.pid) === p.started && kill(p.pid, sig);
const lockFree = () => Bun.spawnSync(["lockf", "-ks", "-t", "0", lock, "true"]).exitCode === 0;
const recorded = () => fs.readdirSync(pids).filter((name) => /^[a-z]+-\d+$/.test(name));
const ppid = (pid: number) =>
  Number(Bun.spawnSync(["/bin/ps", "-o", "ppid=", "-p", String(pid)]).stdout.toString());
/** A record's holder, and a way to make it one that is gone. */
function holderOf(record: string) {
  const file = join(record, "record.json");
  const json: { holder: Identity; boot: string } = JSON.parse(fs.readFileSync(file, "utf8"));
  const gone = { ...json, holder: { ...json.holder, started: "Mon Jan 1 00:00:00 2001" } };
  return { json, gone: () => fs.writeFileSync(file, JSON.stringify(gone)) };
}
// Every wait is for observable state; the cap only bounds a broken run on a loaded machine.
async function until(done: () => boolean, what: string, seconds = 60) {
  for (const deadline = Date.now() + seconds * 1000; !done(); await Bun.sleep(50))
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
}

/** A stream's text so far. */
function collect(stream: ReadableStream<Uint8Array> | undefined) {
  const out = { text: "" };
  const decoder = new TextDecoder();
  void (async () => {
    for await (const chunk of stream ?? []) out.text += decoder.decode(chunk);
  })();
  return out;
}

beforeAll(() => {
  const registry = "packages/oc-plugin/test-utils";
  for (const dir of [join(repo, "scripts"), join(repo, registry), home, pids])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(repo, "scripts/ci-local.ts"), orchestrator);
  fs.writeFileSync(join(repo, "scripts/wrapped.ts"), wrapped);
  fs.writeFileSync(join(repo, "scripts/parent.ts"), parent);
  fs.copyFileSync(
    join(import.meta.dirname, "ci-local-guard.ts"),
    join(repo, "scripts/ci-local-guard.ts"),
  );
  fs.copyFileSync(
    join(import.meta.dirname, "..", registry, "ci-registry.ts"),
    join(repo, registry, "ci-registry.ts"),
  );
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  sha = git("rev-parse", "HEAD");
});

afterEach(() => {
  for (const p of mine) signal(p, "SIGKILL");
  mine = [];
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const ciLocal = (...args: string[]) => [
  process.execPath,
  join(import.meta.dirname, "ci-local.ts"),
  ...args,
];
const launch = (out: "ignore" | "pipe" = "ignore", target = sha) =>
  Bun.spawn(ciLocal(target), { cwd: repo, env, stdio: ["ignore", out, out] });

/** The run started after the markers in \`seen\`, once all fifteen of its processes are there. */
async function processesOf(seen: ReadonlySet<string>) {
  const fresh = () => recorded().filter((name) => !seen.has(name));
  await until(() => fresh().length >= 15, "the run's processes");
  const names = fresh();
  const all = names.map((name) => own(Number(fs.readFileSync(join(pids, name), "utf8"))));
  const at = (prefix: string) => all.filter((_, i) => names[i].startsWith(prefix));
  return { all, at, orchestrator: at("orchestrator-")[0] };
}

/** Starts a run and waits for the orchestrator and both steps with their children and fixtures. */
async function start() {
  const seen = new Set(recorded());
  const launcher = launch();
  own(launcher.pid);
  return { launcher, seen, ...(await processesOf(seen)) };
}

/** Every process stops, and the lock stays held and the record kept until the last one has. */
async function stopsBeforeTheLock(all: readonly Identity[]) {
  let early = 0;
  await until(() => {
    const running = all.some((p) => exists(p.pid));
    if (running && lockFree()) early++;
    return !running;
  }, "the run's processes to stop");
  await until(lockFree, "the lock");
  expect(early).toBe(0);
  expect(fs.readdirSync(join(cache, "trees"))).toEqual([]);
  expect(fs.readdirSync(runs)).toEqual([]);
}

/** The second run starts only once every one of \`first\` is gone; then it is cancelled. */
async function startsAfter(first: readonly Identity[], second: ReturnType<typeof launch>) {
  const seen = new Set(recorded());
  own(second.pid);
  let early = 0;
  const started = () =>
    recorded().some((name) => name.startsWith("orchestrator-") && !seen.has(name));
  await until(
    () => {
      if (started() && first.some((p) => exists(p.pid))) early++;
      return started();
    },
    "the second run",
    90,
  );
  expect(early).toBe(0);
  const run = await processesOf(seen);
  second.kill("SIGINT");
  await stopsBeforeTheLock(run.all);
}

describe("a run's processes and lock", () => {
  test("processes that only read the run's files or work in its job directory are left alone", async () => {
    const run = await start();
    const checkout = join(cache, "trees", sha.slice(0, 12), "gate");
    // Started outside the run, as an editor, \`tail -f\` or another agent reading a CI file would be.
    const reader = Bun.spawn(["/usr/bin/tail", "-f", join(checkout, "scripts/ci-local.ts")], {
      stdio: ["ignore", "ignore", "ignore"],
      cwd: "/",
    });
    const visitor = Bun.spawn(["/bin/sleep", "60"], {
      stdio: ["ignore", "ignore", "ignore"],
      cwd: fs.readFileSync(join(root, "job"), "utf8"),
    });
    const observers = [own(reader.pid), own(visitor.pid)];
    const files = () => Bun.spawnSync(["lsof", "-p", String(reader.pid)]).stdout.toString();
    await until(() => files().includes("scripts/ci-local.ts"), "the reader to open the file");
    signal(run.orchestrator, "SIGKILL");
    await stopsBeforeTheLock(run.all);
    expect(observers.filter((p) => startedAt(p.pid) === p.started)).toEqual(observers);
  }, 120_000);

  test("cancelling the launcher stops the run, then releases the lock", async () => {
    const run = await start();
    run.launcher.kill("SIGINT");
    await stopsBeforeTheLock(run.all);
    expect(await run.launcher.exited).toBe(130);
    expect(fs.existsSync(join(pids, "stopped"))).toBe(true);
  }, 120_000);

  test("a killed launcher stops the run; the lock outlives every step", async () => {
    const run = await start();
    run.launcher.kill("SIGKILL");
    await stopsBeforeTheLock(run.all);
    expect(fs.existsSync(join(pids, "stopped"))).toBe(true);
  }, 120_000);

  test("a killed orchestrator's steps stop themselves; the lock waits for them", async () => {
    fs.rmSync(join(pids, "stopped"), { force: true });
    const run = await start();
    signal(run.orchestrator, "SIGKILL");
    await stopsBeforeTheLock(run.all);
    expect(await run.launcher.exited).toBe(137);
    expect(fs.existsSync(join(pids, "stopped"))).toBe(false);
  }, 120_000);

  test("a step whose guardian was killed is still stopped before the lock is free", async () => {
    const run = await start();
    const command = run.at("step-")[0];
    const guardian = own(ppid(command.pid));
    signal(guardian, "SIGKILL");
    await until(() => !exists(guardian.pid), "the guardian to die");
    expect(exists(command.pid)).toBe(true);
    run.launcher.kill("SIGINT");
    await stopsBeforeTheLock(run.all);
  }, 120_000);
});

test("a second run waits for the lock, and a cancelled one leaves at once", async () => {
  const run = await start();
  const second = launch("pipe");
  own(second.pid);
  const out = collect(second.stdout);
  await until(() => out.text.includes("waiting for the running CI"), "the second run to wait");
  second.kill("SIGINT");
  expect(await second.exited).toBe(130);
  expect(run.all.every((p) => exists(p.pid))).toBe(true);
  run.launcher.kill("SIGINT");
  await stopsBeforeTheLock(run.all);
}, 120_000);

describe("a run that lost its lock", () => {
  test("with its lockf killed, the next run waits for it, not beside it", async () => {
    const run = await start();
    const rows = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,comm="]).stdout.toString();
    const lockf = rows
      .split("\n")
      .map((row) => row.trim().split(/\s+/))
      .find(
        ([, parentPid, command]) =>
          Number(parentPid) === run.launcher.pid && /(^|\/)lockf$/.test(command ?? ""),
      );
    signal(own(Number(lockf![0])), "SIGKILL");
    const second = launch("pipe");
    const waited = new Response(second.stdout).text();
    await startsAfter(run.all, second);
    expect(await waited).toContain("waiting for the running CI");
  }, 120_000);

  test("with its holder killed, the next run stops what it left before its own checkout", async () => {
    const run = await start();
    const [record] = fs.readdirSync(runs);
    signal(own(holderOf(join(runs, record)).json.holder.pid), "SIGKILL");
    // lockf reports a command killed by a signal as EX_SOFTWARE.
    expect(await run.launcher.exited).toBe(70);
    expect(run.all.every((p) => exists(p.pid))).toBe(true);
    await startsAfter(run.all, launch());
  }, 120_000);
});

describe("an earlier run's record", () => {
  test("that cannot be read refuses the next run before its checkout, until cleared", async () => {
    const record = openRun(runs);
    holderOf(record).gone();
    fs.writeFileSync(join(record, FOUND), "12345 garbled\n");
    const trees = () => fs.readdirSync(join(cache, "trees"));
    const before = trees();
    const refused = launch("pipe");
    const stderr = new Response(refused.stderr).text();
    expect(await refused.exited).toBe(75);
    expect(await stderr).toContain(record);
    expect(trees()).toEqual(before);
    expect(fs.existsSync(record)).toBe(true);
    const cleared = Bun.spawnSync(ciLocal("--clear-run-records"), { cwd: repo, env });
    expect(cleared.exitCode).toBe(0);
    expect(cleared.stdout.toString()).toContain("forgot");
    expect(fs.readdirSync(runs)).toEqual([]);
  }, 120_000);

  test("whose processes still run has them stopped and confirmed gone before the next run", async () => {
    const stuck = Bun.spawn(["/bin/sh", "-c", "trap '' TERM; while :; do sleep 0.1; done"], {
      detached: true,
    });
    const identity = own(stuck.pid);
    const record = openRun(runs);
    holderOf(record).gone();
    fs.appendFileSync(addRegistry(record, "job"), `${identity.pid} ${identity.started}\n`);
    await startsAfter([identity], launch());
    expect(stuck.signalCode).toBe("SIGKILL");
  }, 120_000);

  test("signals nothing for a PID that is now another process's, or from another boot", async () => {
    const other = own(Bun.spawn(["/bin/sleep", "60"]).pid);
    const dir = join(root, "stale");
    const [reused, earlier] = [openRun(dir), openRun(dir)];
    fs.appendFileSync(addRegistry(reused, "job"), `${other.pid} Mon Jan 1 00:00:00 2001\n`);
    fs.appendFileSync(addRegistry(earlier, "job"), `${other.pid} ${other.started}\n`);
    holderOf(reused).gone();
    const { json } = holderOf(earlier);
    const old = { ...json, boot: "sec = 1, usec = 0" };
    fs.writeFileSync(join(earlier, "record.json"), JSON.stringify(old));
    expect(await recoverRuns(dir)).toEqual({ busy: undefined, stuck: [] });
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(startedAt(other.pid)).toBe(other.started);
  });
});

test("a commit whose runner predates the run record is refused, and --run needs one", async () => {
  const guard = join(repo, "scripts/ci-local-guard.ts");
  fs.writeFileSync(guard, fs.readFileSync(guard, "utf8").replace("PROTOCOL = 1;", "PROTOCOL = 0;"));
  git("commit", "-qam", "older runner");
  const older = launch("pipe", git("rev-parse", "HEAD"));
  const stderr = new Response(older.stderr).text();
  expect(await older.exited).toBe(2);
  expect(await stderr).toContain("predates the run-record protocol");
  expect(fs.readdirSync(runs)).toEqual([]);
  const direct = Bun.spawnSync(ciLocal("--run", JSON.stringify({ sha, common: repo })), {
    cwd: repo,
    env,
  });
  expect(direct.exitCode).toBe(2);
  expect(direct.stderr.toString()).toContain("--run starts from scripts/ci-local.ts");
});

test("a guarded command's leftover descendants stop with it", async () => {
  const bg = join(root, "leftover");
  const child = guarded(["sh", "-c", `sleep 60 & echo $! > ${bg}; exit 3`], {});
  expect(await child.exited).toBe(3);
  expect(exists(Number(fs.readFileSync(bg, "utf8")))).toBe(false);
});

test("the stop path SIGKILLs a child that ignores SIGTERM, so its group is gone", async () => {
  // guardCommand stops the group once `closed` settles, with a 0.5 s grace instead of 10 s.
  // The child ignores SIGTERM, so only the KILL step ends it: a wrong KILL step leaves it running.
  const marker = join(root, "term-ignored");
  const script = `trap '' TERM; echo $$ > ${marker}.tmp; mv ${marker}.tmp ${marker}; while :; do sleep 0.1; done`;
  let release = () => {};
  const closed = new Promise<void>((resolve) => (release = () => resolve()));
  const run = guardCommand(["sh", "-c", script], false, 0.5, undefined, closed);
  await until(() => fs.existsSync(marker), "the child to ignore SIGTERM", 10);
  const pid = Number(fs.readFileSync(marker, "utf8"));
  try {
    release();
    await until(() => !exists(-pid), "the child's group to be stopped", 10);
    await run;
  } finally {
    if (exists(-pid)) kill(-pid, "SIGKILL");
  }
}, 20_000);

test("a registered PID is signalled only while it is the process registered", async () => {
  const [first, reused] = [1, 2].map(() => Bun.spawn(["/bin/sleep", "60"]));
  const [registeredOne, other] = [own(first.pid), own(reused.pid)];
  const registry = join(root, "registry");
  // other stands for a PID the system gave another process after the registered one ended.
  const lines = [
    `${registeredOne.pid} ${registeredOne.started}`,
    `${other.pid} Mon Jan 1 00:00:00 2001`,
  ];
  fs.writeFileSync(registry, `${lines.join("\n")}\n`);
  const reaped = await reap(() => registered(registry), []);
  expect(reaped).toEqual({ left: [], strangers: [], clean: true });
  expect(first.signalCode).toBe("SIGTERM");
  expect(startedAt(other.pid)).toBe(other.started);
});

test("processes found late get SIGTERM, then SIGKILL; a survivor keeps its record and the next run out", async () => {
  const dir = join(root, "late");
  fs.mkdirSync(dir);
  const script = (name: string, text: string) => {
    fs.writeFileSync(join(dir, name), text);
    return join(dir, name);
  };
  // Each child, in a session of its own, ignores SIGTERM and notes it. It sleeps in the background and
  // waits: a foreground sleep would delay the TERM trap by up to 0.1 s, as long as the scaled grace this
  // test gives the reaper (2 s at 0.05), so on a loaded host the SIGKILL could land before the note.
  const child = script(
    "child.sh",
    `trap 'echo $$ >> ${dir}/term' TERM; echo $$ >> ${dir}/children; ${untilGone(dir)}`,
  );
  // The parent survives SIGTERM and starts a child once it has it, so the reaper finds that one in
  // the wait for SIGKILL; it starts another once its SIGKILL went out (\`go\`), found only then. It
  // is Perl, without children of its own to wait for, which the reaper would stop.
  const go = join(dir, "go");
  const parentScript = script(
    "parent.pl",
    `use POSIX; use Time::HiRes qw(sleep);
my ($term, $went) = (0, 0);
$SIG{TERM} = sub { $term ||= 1 }; $SIG{CHLD} = "IGNORE";
sub child { return if fork; $SIG{CHLD} = "DEFAULT"; POSIX::setsid(); exec "/bin/sh", "${child}"; }
for (;;) {
  if ($term == 1) { child(); $term = 2; }
  if (-e "${go}" && !$went) { child(); $went = 1; }
  sleep 0.05;
}`,
  );
  const quiet = {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"] as ["ignore", "ignore", "ignore"],
  };
  const survivor = own(Bun.spawn(["/usr/bin/perl", parentScript], quiet).pid);
  const record = openRun(join(dir, "runs"));
  fs.appendFileSync(addRegistry(record, "job"), `${survivor.pid} ${survivor.started}\n`);
  // No SIGKILL reaches the parent, as with a process stuck in uninterruptible I/O.
  const send = (pid: number, sig: NodeJS.Signals) => {
    if (pid !== survivor.pid || sig !== "SIGKILL") return kill(pid, sig);
    fs.writeFileSync(go, "");
    return true;
  };
  // The second child is found two seconds in and stopped by four. The survivor never goes, so the reap
  // always runs to its deadline: 20 seconds (1 s at the tests' time scale) leaves room for a loaded host to
  // start the Perl parent's late child, which at 8 (400 ms) it did not always (the child outlived the reap).
  const { left, clean } = await reapRun(record, [], { grace: 2, deadline: 18, send });
  const numbers = (file: string) =>
    fs
      .readFileSync(join(dir, file), "utf8")
      .trim()
      .split("\n")
      .map(Number)
      .sort((a, b) => a - b);
  const children = numbers("children");
  expect(children).toHaveLength(2);
  expect(numbers("term")).toEqual(children);
  expect(children.filter(exists)).toEqual([]);
  expect([clean, left.map(({ pid }) => pid)]).toEqual([false, [survivor.pid]]);
  // Kept for a recovery: the children it found are in the record too.
  const found = registered(join(record, FOUND))!.map(({ pid }) => pid);
  expect(found).toEqual(expect.arrayContaining(children));

  // The next run's recovery cannot stop it either, and refuses; once it is gone, the record clears.
  holderOf(record).gone();
  const refused = await recoverRuns(join(dir, "runs"), { grace: 1, deadline: 1, send });
  expect(refused.stuck).toHaveLength(1);
  expect(refused.stuck[0]).toStartWith(`${survivor.pid} `);
  expect(fs.existsSync(record)).toBe(true);
  signal(survivor, "SIGKILL");
  await until(() => !exists(survivor.pid), "the survivor");
  expect(await recoverRuns(join(dir, "runs"))).toEqual({ busy: undefined, stuck: [] });
  expect(fs.readdirSync(join(dir, "runs"))).toEqual([]);
}, 120_000);

test("the detached fixtures end by themselves once their directory is gone", async () => {
  // What a run cut short leaves behind: nothing signals these, so only their own bound ends them.
  const base = fs.mkdtempSync(join(tmpdir(), "ci-guard-lifetime-"));
  const marks = join(base, "pids");
  const tree = join(base, "tree");
  fs.mkdirSync(marks);
  fs.mkdirSync(join(tree, "scripts"), { recursive: true });
  fs.writeFileSync(join(tree, "scripts/parent.ts"), parentFixture(base, marks));
  fs.writeFileSync(join(tree, "scripts/wrapped.ts"), wrappedFixture(base, marks));
  fs.writeFileSync(
    join(base, "child.sh"),
    `echo $$ > ${marks}/.child-$$; /bin/mv ${marks}/.child-$$ ${marks}/child-$$; ${untilGone(base)}`,
  );
  const quiet = {
    cwd: tree,
    detached: true,
    stdio: ["ignore", "ignore", "ignore"] as ["ignore", "ignore", "ignore"],
  };
  const started = [
    own(Bun.spawn([process.execPath, "scripts/parent.ts"], quiet).pid),
    own(Bun.spawn([process.execPath, "scripts/wrapped.ts"], quiet).pid),
    own(Bun.spawn(["/bin/sh", join(base, "child.sh")], quiet).pid),
  ];
  try {
    await until(
      () =>
        fs.readdirSync(marks).filter((name) => /^(parent|wrapped|child)-\d+$/.test(name)).length ===
        3,
      "the fixtures",
    );
    for (const { pid } of started) expect(exists(pid)).toBe(true);
    fs.rmSync(base, { recursive: true, force: true });
    await until(() => started.every(({ pid }) => !exists(pid)), "the fixtures to end", 10);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

describe("a recovery", () => {
  test("stops a registered step's group that outlived its leader and the holder", async () => {
    const runs_ = join(root, "departed");
    const record = openRun(runs_);
    holderOf(record).gone();
    const marker = join(root, "departed-child");
    // The registered leader leaves a child in its own group, which ignores SIGTERM, and exits.
    const script = `(trap '' TERM; exec /bin/sleep 600) & echo $! > ${marker}.new; mv ${marker}.new ${marker}`;
    const argv = ciCommand(["/bin/sh", "-c", script], addRegistry(record, "job"));
    const leader = Bun.spawn(argv, { detached: true, stdio: ["ignore", "ignore", "ignore"] });
    await leader.exited;
    await until(() => fs.existsSync(marker), "the leader's child");
    const member = own(Number(fs.readFileSync(marker, "utf8")));
    const pgid = Bun.spawnSync(["/bin/ps", "-o", "pgid=", "-p", String(member.pid)]).stdout;
    expect(Number(pgid.toString())).toBe(leader.pid);
    expect(await recoverRuns(runs_, { grace: 1 })).toEqual({ busy: undefined, stuck: [] });
    // Gone because recovery stopped it, well before it would end by itself.
    await until(() => !exists(member.pid), "the group's member", 5);
    expect(fs.readdirSync(runs_)).toEqual([]);
  }, 120_000);

  test("keeps a record pending while a registered process's start time cannot be read", async () => {
    const runs_ = join(root, "unknown");
    const record = openRun(runs_);
    holderOf(record).gone();
    const leader = own(Bun.spawn(["/bin/sleep", "60"], { detached: true }).pid);
    fs.appendFileSync(addRegistry(record, "job"), `${leader.pid} ${leader.started}\n`);
    // ps lists the process with its PID and group, but not its start time.
    const columns = "pid=,ppid=,pgid=,stat=,lstart=,command=";
    const cLocale = { PATH: "/usr/bin:/bin", LC_ALL: "C" };
    const row = new RegExp(
      `^(\\s*${leader.pid}\\s+\\d+\\s+\\d+\\s+\\S+)\\s+\\w{3} \\w{3}\\s+\\d+ [\\d:]+ \\d{4}`,
      "m",
    );
    const ps = () =>
      Bun.spawnSync(["/bin/ps", "-axo", columns], { env: cLocale })
        .stdout.toString()
        .replace(row, "$1");
    expect(ps()).not.toMatch(row);
    const { stuck } = await recoverRuns(runs_, { grace: 1, deadline: 1, ps });
    expect(stuck).toHaveLength(1);
    expect(fs.existsSync(record)).toBe(true);
    expect(startedAt(leader.pid)).toBe(leader.started);
  }, 120_000);

  test("reads every registry in a record, not only those its index lists", async () => {
    const runs_ = join(root, "index");
    const truncated = openRun(runs_);
    holderOf(truncated).gone();
    const child = Bun.spawn(["/bin/sh", "-c", "trap '' TERM; while :; do sleep 0.1; done"], {
      detached: true,
    });
    const identity = own(child.pid);
    fs.appendFileSync(addRegistry(truncated, "job"), `${identity.pid} ${identity.started}\n`);
    fs.writeFileSync(join(truncated, "registries"), "");
    expect(await recoverRuns(runs_, { grace: 1 })).toEqual({ busy: undefined, stuck: [] });
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    // A registry the index lists but that is gone leaves its record pending.
    const missing = openRun(runs_);
    holderOf(missing).gone();
    fs.rmSync(addRegistry(missing, "job"));
    expect((await recoverRuns(runs_)).stuck).toHaveLength(1);
    expect(fs.readdirSync(runs_)).toEqual([missing.slice(runs_.length + 1)]);
  }, 120_000);
});

describe("a job's reap", () => {
  // bun test --parallel runs each worker as the leader of a group of its own under the job's step.
  // A release-script fixture outlived its worker when a job timed out: launchd adopted it, nothing
  // linked it to the job any more, and it ran for hours (docs/testing.md#job-isolation).
  test("stops a group a step's child led once launchd has adopted its members", async () => {
    const dir = fs.mkdtempSync(join(root, "adopted."));
    const registry = join(dir, "job.processes");
    fs.writeFileSync(registry, "");
    const [worker, member] = [join(dir, "worker"), join(dir, "member")];
    // The worker leads a group of its own and leaves a member there that ignores SIGTERM.
    const inner = `echo $$ > ${worker}; trap "" TERM; /bin/sleep 600 & echo $! > ${member}.new; mv ${member}.new ${member}; wait`;
    const script = `${setsid} /bin/sh -c '${inner}' & wait`;
    const launcher = Bun.spawn(ciCommand(["/bin/sh", "-c", script], registry), {
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    await until(() => fs.existsSync(member), "the worker's member");
    const [w, m] = [worker, member].map((file) => own(Number(fs.readFileSync(file, "utf8"))));
    own(launcher.pid);
    // The orchestrator's watcher sees the job's processes while the step runs.
    adoptGroups([registry]);
    expect(registered(registry)!.map(({ pid }) => pid)).toEqual([launcher.pid, w.pid]);
    // The worker dies, as Bun's did when the job timed out, and the step ends.
    signal(w, "SIGKILL");
    await launcher.exited;
    await until(() => ppid(m.pid) === 1, "launchd to adopt the member");

    const reaped = await reap(() => registered(registry), [], { departed: true, grace: 1 });
    expect(reaped.clean).toBe(true);
    // Gone because the reap stopped it, well before it would end by itself.
    expect(startedAt(m.pid)).not.toBe(m.started);
  }, 60_000);
});

describe("the gate and the heavy slots", () => {
  // A run takes the gate, then a heavy slot (hold()). A launcher that holds the slot that run waits
  // for, and waits for the gate, would hold both runs forever.
  test("a launcher that holds a heavy slot does not wait for a busy gate; one without waits", async () => {
    fs.mkdirSync(cache, { recursive: true });
    const gate = Bun.spawn(["lockf", "-k", lock, "/bin/sleep", "60"], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    const held = own(gate.pid);
    await until(() => !lockFree(), "the gate");
    const slots = { ...env, HOORSE_HEAVY_SLOTS: "1" };
    const slot = join(home, ".cache/hoorse-heavy.lock");
    const holder = Bun.spawn(["lockf", "-k", slot, ...ciLocal(sha)], {
      cwd: repo,
      env: slots,
      stdio: ["ignore", "pipe", "pipe"],
    });
    own(holder.pid);
    const refused = collect(holder.stderr);
    const code = await Promise.race([holder.exited, Bun.sleep(20_000).then(() => "waiting")]);
    if (code === "waiting") holder.kill("SIGKILL");
    expect(code).toBe(75);
    expect(refused.text).toContain("holds a heavy slot");
    // Without a slot, it waits for the gate until it is cancelled.
    const waiting = Bun.spawn(ciLocal(sha), {
      cwd: repo,
      env: slots,
      stdio: ["ignore", "pipe", "pipe"],
    });
    own(waiting.pid);
    const said = collect(waiting.stdout);
    await until(() => said.text.includes("waiting for the running CI"), "the wait for the gate");
    waiting.kill("SIGINT");
    expect(await Promise.race([waiting.exited, Bun.sleep(10_000).then(() => "stuck")])).toBe(130);
    signal(held, "SIGKILL");
  }, 60_000);
});
