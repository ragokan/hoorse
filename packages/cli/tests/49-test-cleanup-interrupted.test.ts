import { test } from "bun:test";
import assert from "node:assert";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { processOutput, spawnTestProcess, testDirectory } from "./helpers/cleanup.ts";
import { running, waitFor } from "./helpers/process.ts";

const CLI_ROOT = join(import.meta.dirname, "..");
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("HOORSE_")),
);

/** The given processes still running after a bounded wait for them to end. */
async function stillRunning(pids: number[], ms = 5_000): Promise<number[]> {
  const deadline = Date.now() + ms;
  let left = running(pids);
  while (left.length > 0 && Date.now() < deadline) {
    await Bun.sleep(50);
    left = running(pids);
  }
  return left;
}

const FIXTURE = ["test", "--isolate", "./tests/fixtures/interrupted-daemon-test.ts"];
const LAUNCHER = join(CLI_ROOT, "tests/fixtures/forwarding-launcher.ts");

/** Starts the fixture with `argv` and waits for the processes it reports. */
async function startFixture(argv: string[], env: NodeJS.ProcessEnv = {}) {
  const [command, ...args] = argv;
  const child = spawnTestProcess(command!, args, {
    cwd: CLI_ROOT,
    env: { ...environment, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stderr?.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })),
  );
  const pids = await new Promise<number[]>((resolve, reject) => {
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
      const line = stdout.split("\n").find((text) => text.startsWith("STARTED "));
      if (line) resolve(JSON.parse(line.slice("STARTED ".length)) as number[]);
    });
    void exited.then(() =>
      reject(new Error(`the fixture ended before it started anything:\n${stderr}`)),
    );
  });
  return { leader: child.pid!, pids, exited, stderr: () => stderr };
}

/** Ends the fixture with `end`, then requires it to exit as `expected` and leave nothing running. */
async function interrupt(
  run: Awaited<ReturnType<typeof startFixture>>,
  end: () => unknown,
  expected: { code: number | null; signal: NodeJS.Signals | null },
) {
  try {
    await end();
    assert.deepStrictEqual(await run.exited, expected, run.stderr());
    // The exit path signals what the test started and returns; those processes may still be dying.
    assert.deepStrictEqual(await stillRunning(run.pids), [], `still running:\n${run.stderr()}`);
  } finally {
    // A broken cleanup must not leak through this check either.
    for (const pid of running(run.pids)) process.kill(pid, "SIGKILL");
  }
}

// Ctrl-C reaches only the terminal's foreground group, and a test's processes run in groups of their
// own: an interrupted or exiting CLI test run stops them itself. In a parallel run, Bun's coordinator
// passes Ctrl-C on to each worker as SIGTERM.
for (const signal of ["SIGINT", "SIGTERM"] as const)
  test(`49-test-cleanup-interrupted: ${signal} stops what the running test started`, async () => {
    const run = await startFixture([process.execPath, ...FIXTURE]);
    await interrupt(run, () => process.kill(run.leader, signal), { code: null, signal });
  }, 60_000);

// The CLI's temporary HOME, which the fixture makes when it loads local-cli. A signal ends a run without
// its exit event, so only the cleanup of an interrupted run can remove it.
const cliHomesIn = async (directory: string) =>
  (await readdir(directory)).filter((name) => name.startsWith("hoorse-test-cli-os-home-"));

for (const signal of ["SIGINT", "SIGTERM"] as const)
  test(`49-test-cleanup-interrupted: ${signal} removes the CLI's temporary HOME`, async () => {
    const tmp = await testDirectory("hoorse-cleanup-tmp-");
    const run = await startFixture([process.execPath, ...FIXTURE], { TMPDIR: tmp });
    assert.strictEqual((await cliHomesIn(tmp)).length, 1, "the fixture made no CLI HOME");
    await interrupt(run, () => process.kill(run.leader, signal), { code: null, signal });
    assert.deepStrictEqual(await cliHomesIn(tmp), []);
  }, 60_000);

test("49-test-cleanup-interrupted: a run that ends on its own removes the CLI's temporary HOME", async () => {
  const tmp = await testDirectory("hoorse-cleanup-tmp-");
  const child = spawnTestProcess(
    process.execPath,
    ["test", "--isolate", "./tests/fixtures/passing-cli-home-test.ts"],
    { cwd: CLI_ROOT, env: { ...environment, TMPDIR: tmp }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const result = await processOutput(child);
  assert.strictEqual(result.exitCode, 0, result.stderr.toString());
  assert.deepStrictEqual(await cliHomesIn(tmp), []);
}, 60_000);

test("49-test-cleanup-interrupted: an exit removes the CLI's temporary HOME", async () => {
  const tmp = await testDirectory("hoorse-cleanup-tmp-");
  const run = await startFixture([process.execPath, ...FIXTURE], {
    CLEANUP_FIXTURE_EXIT: "1",
    TMPDIR: tmp,
  });
  assert.strictEqual((await cliHomesIn(tmp)).length, 1, "the fixture made no CLI HOME");
  await interrupt(run, () => {}, { code: 3, signal: null });
  assert.deepStrictEqual(await cliHomesIn(tmp), []);
}, 60_000);

test("49-test-cleanup-interrupted: an exit stops what the running test started", async () => {
  const run = await startFixture([process.execPath, ...FIXTURE], { CLEANUP_FIXTURE_EXIT: "1" });
  await interrupt(run, () => {}, { code: 3, signal: null });
}, 60_000);

// A terminal sends Ctrl-C to its foreground group, here a launcher and the run it started, and the
// launcher passes it on as `bun run t` does: the run gets SIGINT twice, a few milliseconds apart.
test("49-test-cleanup-interrupted: Ctrl-C to a forwarding launcher's group stops what the running test started", async () => {
  const run = await startFixture([process.execPath, LAUNCHER, process.execPath, ...FIXTURE]);
  // The launcher exits as its run did, by SIGINT.
  await interrupt(run, () => process.kill(-run.leader, "SIGINT"), { code: 130, signal: null });
}, 60_000);

// The same, without the race: whether the launcher's copy arrives before the run has handled the
// first signal is up to the scheduler, and two signals pending together merge into one. Here the
// second comes once the cleanup has begun, which kills the recorded command first, while it waits
// out the grace of a process that ignores SIGTERM.
test("49-test-cleanup-interrupted: a second SIGINT during the cleanup waits for it", async () => {
  const run = await startFixture([process.execPath, ...FIXTURE], { CLEANUP_FIXTURE_STUBBORN: "1" });
  const command = run.pids[0]!;
  await interrupt(
    run,
    async () => {
      process.kill(run.leader, "SIGINT");
      await waitFor(() => running([command]).length === 0, 10_000, "the cleanup never began", 10);
      process.kill(run.leader, "SIGINT");
    },
    { code: null, signal: "SIGINT" },
  );
}, 60_000);

// A test starts a CLI each time it polls a daemon's status, as test 22 does while its daemon starts. A CLI started as
// its run is interrupted is in none of the run's groups, so it outlives the run and writes into the homes the cleanup
// has removed. Nothing it leaves may remain.
const STATUS_POLL = ["test", "--isolate", "./tests/fixtures/interrupted-status-poll-test.ts"];

/** The processes whose command line names `path`, as a CLI's `--home` does. */
function processesNaming(path: string): number[] {
  const ps = Bun.spawnSync(["/bin/ps", "-axww", "-o", "pid=,command="]);
  return ps.stdout
    .toString()
    .split("\n")
    .filter((line) => line.includes(path))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

const hoorseEntriesIn = async (directory: string) =>
  (await readdir(directory)).filter((name) => name.startsWith("hoorse-"));

test("49-test-cleanup-interrupted: a CLI started as the run is interrupted leaves no temporary directory", async () => {
  const tmp = await testDirectory("hoorse-cleanup-tmp-");
  const run = await startFixture([process.execPath, ...STATUS_POLL], { TMPDIR: tmp });
  await interrupt(run, () => process.kill(run.leader, "SIGTERM"), {
    code: null,
    signal: "SIGTERM",
  });
  await waitFor(
    () => processesNaming(tmp).length === 0,
    20_000,
    "a CLI the run started is still running",
    100,
  );
  assert.deepStrictEqual(await hoorseEntriesIn(tmp), []);
}, 60_000);
