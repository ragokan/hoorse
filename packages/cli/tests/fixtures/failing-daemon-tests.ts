// Run only by 48-test-cleanup.test.ts. Each test starts processes and then fails, as a broken test
// does, and prints them once they run; none of them may outlive the test. When a test times out, Bun
// kills the processes it spawned before the cleanup runs, and what those started is left over.
import { test } from "bun:test";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readDaemonInstance } from "@hoorse/server/daemon-control";
import { acquirePidLock } from "../../../server/src/server/pid-lock.ts";
import { collectProcessTree } from "../../../server/src/utils/process-tree.ts";
import { daemonHome, processOutput, spawnTestProcess, testDirectory } from "../helpers/cleanup.ts";
import { runLocalHoorse } from "../helpers/local-cli.ts";
import { getAvailablePort } from "../../../../test-utils/ports";
import { waitFor } from "../helpers/process.ts";
import { testDaemonEnv } from "../helpers/test-daemon.ts";

const CLI_ROOT = join(import.meta.dirname, "../..");

const ENVIRONMENT = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("HOORSE_")),
);

function report(name: string, pids: number[], home?: string): void {
  console.log(`STARTED ${JSON.stringify({ name, pids, home })}`);
}

/** A home whose daemon listens on a loopback port the OS picks. */
async function configuredHome(home: string): Promise<string> {
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "config.json"),
    `${JSON.stringify({ version: 1, daemon: { listen: "127.0.0.1:0" } })}\n`,
  );
  return home;
}

/**
 * Once `hoorse daemon status` finds the daemon running, in `home` or in the home a command that
 * names none uses, prints it, every process below it and the home status names.
 */
async function reportDaemon(name: string, home: string | null): Promise<void> {
  let status: { localDaemon?: string; pid?: number; home?: string } = {};
  await waitFor(
    async () => {
      const args = ["daemon", "status", "--json", ...(home ? [`--home=${home}`] : [])];
      const result = await runLocalHoorse(args);
      status = result.exitCode === 0 ? JSON.parse(result.stdout.toString()) : {};
      return status.localDaemon === "running" && typeof status.pid === "number";
    },
    20_000,
    `the ${name} daemon never ran`,
  );
  report(name, [...(await collectProcessTree(status.pid!)).keys()], status.home);
}

/**
 * Once the pid lock in `home` names a running daemon, prints it and every process below it. Reads
 * the lock and the process table, where a `daemon status` would name the home.
 */
async function reportLocked(name: string, home: string): Promise<void> {
  let pids: number[] = [];
  await waitFor(
    async () => {
      const lock = await readDaemonInstance(home);
      pids = lock ? [...(await collectProcessTree(lock.pid)).keys()] : [];
      return pids.length >= 1;
    },
    20_000,
    `the ${name} daemon never took its lock`,
  );
  report(name, pids);
}

/** The first line `child` prints. */
function firstLine(child: { stdout: NodeJS.ReadableStream | null }): Promise<string> {
  return new Promise((resolve) =>
    child.stdout?.once("data", (chunk) => resolve(String(chunk).trim())),
  );
}

// Only `--home=` names this home: it is no test directory itself.
test("a daemon start with --home=, then a failed assertion", async () => {
  const home = await configuredHome(join(await testDirectory("hoorse-cleanup-start-"), "home"));
  const started = await runLocalHoorse(["daemon", "start", `--home=${home}`]);
  if (started.exitCode !== 0) throw new Error(`daemon start failed: ${started.stderr.toString()}`);
  await reportDaemon("start", home);
  throw new Error("forced failure after daemon start");
});

test("a daemon start that names no home, then a failed assertion", async () => {
  const listen = await runLocalHoorse(["daemon", "config", "set", "daemon.listen", "127.0.0.1:0"]);
  if (listen.exitCode !== 0) throw new Error(`config set failed: ${listen.stderr.toString()}`);
  const started = await runLocalHoorse(["daemon", "start"]);
  if (started.exitCode !== 0) throw new Error(`daemon start failed: ${started.stderr.toString()}`);
  await reportDaemon("start-own-home", null);
  throw new Error("forced failure after daemon start in the test's own home");
});

test("a daemon run, then a failed assertion once its daemon runs", async () => {
  const home = await configuredHome(await testDirectory("hoorse-cleanup-run-"));
  // `daemon run` keeps the daemon in the foreground, so its command ends only if the daemon fails.
  const ended = runLocalHoorse(["daemon", "run", "--home", home]).then(
    (result) => `daemon run ended: ${result.stderr.toString()}`,
  );
  const early = await Promise.race([ended, reportDaemon("run", home).then(() => null)]);
  if (early !== null) throw new Error(early);
  throw new Error("forced failure while daemon run holds its daemon");
});

test("a command still running, then a timeout", async () => {
  // Its output goes nowhere: a survivor must not hold the checking test's pipes open.
  const shell = spawnTestProcess("/bin/sh", ["-c", "sleep 600; true"], { stdio: "ignore" });
  let child = 0;
  await waitFor(
    () => {
      child = Number(
        Bun.spawnSync(["pgrep", "-P", String(shell.pid!)])
          .stdout.toString()
          .trim(),
      );
      return child > 0;
    },
    5_000,
    "the command never started its child",
  );
  report("command", [shell.pid!, child]);
  await processOutput(shell);
}, 2_000);

// The child calls setsid: only the walk below the test process reaches it, while its parent runs.
test("a command whose child left its group, then a failed assertion", async () => {
  const command = spawnTestProcess(
    process.execPath,
    [
      "-e",
      'const c = require("node:child_process").spawn("/bin/sleep", ["600"], { detached: true, stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000);',
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  report("left-group", [command.pid!, Number(await firstLine(command))]);
  throw new Error("forced failure while a child that left its group runs");
});

// Only its test directory names this home: `daemon start` runs as a plain process, and its
// daemon leaves the CLI's group and outlives it.
test("a daemon start spawned directly in a test directory, then a failed assertion", async () => {
  const home = await configuredHome(await testDirectory("hoorse-cleanup-direct-"));
  const started = await processOutput(
    spawnTestProcess(process.execPath, [join(CLI_ROOT, "src/index.ts"), "daemon", "start"], {
      env: { ...ENVIRONMENT, HOORSE_HOME: home, HOME: home },
      stdio: ["ignore", "ignore", "pipe"],
    }),
  );
  if (started.exitCode !== 0) throw new Error(`daemon start failed: ${started.stderr.toString()}`);
  await reportLocked("direct-start", home);
  throw new Error("forced failure after a daemon start spawned directly");
});

// Test 23's shape: a daemon spawned directly, which no CLI command names before the timeout.
test("a daemon spawned directly, then a timeout", async () => {
  const home = await testDirectory("hoorse-cleanup-daemon-");
  spawnTestProcess(process.execPath, ["../server/src/server/daemon-process.ts"], {
    cwd: CLI_ROOT,
    env: testDaemonEnv(home, await getAvailablePort()),
    stdio: "ignore",
  });
  await reportLocked("daemon", home);
  await new Promise(() => {});
}, 2_000);

// A lock whose owner started after it was written, as a process that reused a daemon's PID did. The
// owner started during the test, from a process that exits at once, so it is in no recorded group
// and below nothing: only the lock could lead the cleanup to it.
test("a home whose lock names a process younger than the lock, then a failed assertion", async () => {
  const home = await testDirectory("hoorse-cleanup-reused-");
  const before = Date.now();
  const started = await processOutput(
    spawnTestProcess(
      process.execPath,
      [
        "-e",
        'const c = require("node:child_process").spawn("/bin/sleep", ["600"], { detached: true, stdio: "ignore" }); c.unref(); console.log(c.pid);',
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    ),
  );
  const pid = Number(started.stdout.toString().trim());
  await acquirePidLock(home, null, { ownerPid: pid });
  const lock = join(home, "hoorse.pid");
  const written = JSON.parse(await readFile(lock, "utf8")) as Record<string, unknown>;
  // Start times count whole seconds: two seconds before the spawn is before any reading of it.
  const earlier = new Date(before - 2_000);
  await writeFile(lock, JSON.stringify({ ...written, startedAt: earlier.toISOString() }));
  await utimes(lock, earlier, earlier);
  console.log(`SPARED ${JSON.stringify({ name: "reused", pid })}`);
  throw new Error("forced failure with a lock older than its owner");
});

// 48-test-cleanup.test.ts writes this lock, naming a process it started before this test began.
const olderHome = process.env.CLEANUP_FIXTURE_OLDER_HOME;
test.skipIf(!olderHome)(
  "a home whose lock names a process older than the test, then a failed assertion",
  () => {
    daemonHome(olderHome!);
    throw new Error("forced failure with an older process's lock");
  },
);
