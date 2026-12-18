import { test } from "bun:test";
import assert from "node:assert";
import { readFile, symlink } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { acquirePidLock } from "../../server/src/server/pid-lock.ts";
import {
  daemonHome,
  hasExited,
  processOutput,
  removeAfterTest,
  spawnTestProcess,
  testDirectory,
} from "./helpers/cleanup.ts";
import { running } from "./helpers/process.ts";

const CLI_ROOT = join(import.meta.dirname, "..");
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("HOORSE_")),
);

// Nothing a CLI test starts may outlive it, however the test ends, and its cleanup stops nothing
// else. The fixture's tests start processes and then fail: by a thrown error or a timeout, after
// `hoorse daemon start`, while `hoorse daemon run` runs, while commands they started run their own
// children, and with a directly spawned daemon. Once that run is over, none of the processes
// they reported may still run. Processes they did not start must: an orphan in the fixture's own
// group, a process older than the test that a lock in one of its homes names, and one younger than
// the lock that names it.
test("48-test-cleanup: a failed or timed-out test stops what it started and nothing else", async () => {
  const scratch = await testDirectory("hoorse-cleanup-check-");
  const older = spawnTestProcess("/bin/sleep", ["600"], { stdio: "ignore" });
  const olderSpawned = Date.now();
  const olderHome = join(scratch, "older");
  await acquirePidLock(olderHome, null, { ownerPid: older.pid! });
  // Start times count whole seconds: let the fixture's tests begin in a later second.
  await Bun.sleep(Math.floor(olderSpawned / 1000) * 1000 + 1000 - Date.now());
  const strangerFile = join(scratch, "stranger.pid");
  // The fixture leads a group of its own. Its shell first leaves a `sleep` in that group, orphaned
  // to launchd as an earlier command's background job is, and then becomes the test runner.
  const fixture = spawnTestProcess(
    "/bin/sh",
    [
      "-c",
      '( /bin/sleep 600 </dev/null >/dev/null 2>&1 & echo $! > "$0" ); exec "$@"',
      strangerFile,
      process.execPath,
      "test",
      "--isolate",
      "./tests/fixtures/failing-daemon-tests.ts",
    ],
    {
      cwd: CLI_ROOT,
      env: { ...environment, CLEANUP_FIXTURE_OLDER_HOME: olderHome },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const result = await processOutput(fixture);
  const [code, stdout, stderr] = [
    result.exitCode,
    result.stdout.toString(),
    result.stderr.toString(),
  ];
  const stranger = Number(await readFile(strangerFile, "utf8"));
  const reported = (marker: string) =>
    stdout
      .split("\n")
      .filter((line) => line.startsWith(marker))
      .map((line) => JSON.parse(line.slice(marker.length)));
  const started: { name: string; pids: number[]; home?: string }[] = reported("STARTED ");
  const spared: { name: string; pid: number }[] = reported("SPARED ");
  try {
    // Every test reached its processes and failed as forced, or this proves nothing.
    assert.notStrictEqual(code, 0, stderr);
    assert.deepStrictEqual(
      started.map((entry) => entry.name).toSorted(),
      ["command", "daemon", "direct-start", "left-group", "run", "start", "start-own-home"],
      stderr,
    );
    // The command case and the daemon case.
    assert.strictEqual(stderr.match(/timed out after \d+ms/g)?.length, 2, stderr);
    for (const failure of [
      "forced failure after daemon start",
      "forced failure after daemon start in the test's own home",
      "forced failure after a daemon start spawned directly",
      "forced failure while daemon run holds its daemon",
      "forced failure while a child that left its group runs",
      "forced failure with an older process's lock",
      "forced failure with a lock older than its owner",
    ])
      assert(stderr.includes(failure), `missing "${failure}" in:\n${stderr}`);
    // The orphan sat in the fixture's group, where a scan of that group would have found it.
    const [ppid, pgid] = Bun.spawnSync(["/bin/ps", "-o", "ppid=,pgid=", "-p", String(stranger)])
      .stdout.toString()
      .trim()
      .split(/\s+/)
      .map(Number);
    assert.deepStrictEqual(
      {
        leftRunning: started
          .filter((entry) => running(entry.pids).length > 0)
          .map((entry) => entry.name),
        stopped: [
          { name: "stranger", pid: stranger },
          { name: "older", pid: older.pid! },
          ...spared,
        ]
          .filter(({ pid }) => running([pid]).length === 0)
          .map(({ name }) => name),
        stranger: { ppid, pgid },
        // A daemon command that names no home runs in the CLI's default, under its temporary HOME.
        ownHome: started
          .find((entry) => entry.name === "start-own-home")
          ?.home?.replace(/\/hoorse-test-cli-os-home-[^/]+\//, "/<cli home>/"),
      },
      {
        leftRunning: [],
        stopped: [],
        stranger: { ppid: 1, pgid: fixture.pid },
        ownHome: join(tmpdir(), "<cli home>", ".hoorse"),
      },
    );
    assert.notStrictEqual(spared.length, 0, stderr);
  } finally {
    // A broken cleanup must not leak through this check either.
    const ours = [stranger, older.pid!, ...spared.map(({ pid }) => pid)];
    for (const pid of running([...ours, ...started.flatMap((entry) => entry.pids)]))
      process.kill(pid, "SIGKILL");
  }
}, 120_000);

test("48-test-cleanup: a home or directory outside the temporary directory is refused", async () => {
  // None of these holds a daemon or anything to remove, so a cleanup that took them stops nothing.
  const outside = join(tmpdir(), "..", `hoorse-cleanup-outside-${process.pid}`);
  const link = join(await testDirectory("hoorse-cleanup-link-"), "home");
  await symlink(userInfo().homedir, link);
  for (const home of [userInfo().homedir, ".hoorse", outside, link])
    assert.throws(() => daemonHome(home), /Refusing/, home);
  assert.throws(() => removeAfterTest(outside), /Refusing/);
});

// macOS answers a signal to a process group whose members are all exiting with EPERM. `ps` shows a
// member in that state as E ("trying to exit", `?NEs` below), before it is a Z awaiting reaping. A
// cleanup that counted it live took the EPERM for a real failure.
test("48-test-cleanup: a process that is exiting has exited, as one awaiting reaping has", () => {
  for (const stat of ["Z", "ZN", "?NEs", "UE"]) assert.strictEqual(hasExited(stat), true, stat);
  for (const stat of ["Ss", "R+", "S<", "U", "Is", "T"])
    assert.strictEqual(hasExited(stat), false, stat);
});
