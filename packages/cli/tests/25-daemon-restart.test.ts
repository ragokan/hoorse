import { test } from "bun:test";
import assert from "node:assert";
import type { ChildProcess } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DaemonClient, DaemonConnectionError } from "@hoorse/client/internal/daemon-client";
import { readDaemonInstance } from "@hoorse/server/daemon-control";
import { runLocalHoorse } from "./helpers/local-cli.ts";
import { getAvailablePort } from "../../../test-utils/ports";
import { testDaemonEnv } from "./helpers/test-daemon.ts";
import { isProcessRunning, readCapturedDaemonLogs, waitFor } from "./helpers/process.ts";
import { spawnTestProcess, testDirectory } from "./helpers/cleanup.ts";
import { closing } from "../../../test-utils/closing.ts";

const READY_TIMEOUT_MS = 120_000;

/** Asks for a restart the way the app's Settings does, then waits for a daemon with another PID. */
async function restartLikeTheApp(listen: string): Promise<{ before: number; after: number }> {
  await using client = closing(
    new DaemonClient({
      url: `ws://${listen}/ws`,
      clientId: "daemon-restart-test",
      connectTimeoutMs: 5000,
    }),
  );
  await client.connect();
  const before = (await client.getDaemonStatus()).pid;
  const ack = await client.restartServer("settings_update");
  assert.strictEqual(ack.status, "restart_requested", "restart request should be acknowledged");
  let after = before;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  await waitFor(
    async () => {
      try {
        const observed = await client.getDaemonStatus({
          timeout: Math.max(1, deadline - Date.now()),
        });
        after = observed.pid;
        return after !== before && isProcessRunning(after);
      } catch (error) {
        if (error instanceof DaemonConnectionError) return false;
        throw error;
      }
    },
    READY_TIMEOUT_MS,
    "daemon pid did not change after the restart request",
  );
  return { before, after };
}

// A daemon `hoorse daemon start` launched, as the desktop app does, has nothing to relaunch it: it
// starts its successor itself, which keeps the launch's startedAt.
test("25-daemon-restart relaunches a daemon that daemon start launched", async () => {
  const port = await getAvailablePort();
  const hoorseHome = await testDirectory("hoorse-restart-detached-");
  const env = testDaemonEnv(hoorseHome, port);
  // `daemon start` drops HOORSE_LISTEN, so the test port goes in the home's config.
  await writeFile(
    join(hoorseHome, "config.json"),
    `${JSON.stringify({ version: 1, daemon: { listen: `127.0.0.1:${port}` } })}\n`,
  );

  const started = await runLocalHoorse(
    ["daemon", "start", "--home", hoorseHome, "--timeout", "120", "--json"],
    env,
  );
  assert.strictEqual(started.exitCode, 0, `start should succeed: ${started.stderr.toString()}`);
  const launch = await readDaemonInstance(hoorseHome);
  assert(launch?.listen, "the started daemon should publish its endpoint");

  const app = await restartLikeTheApp(launch.listen);
  assert.strictEqual(app.before, launch.pid, "the daemon is one process: its status names it");
  await waitFor(() => !isProcessRunning(app.before), 15_000, "the replaced daemon kept running");
  const successor = await readDaemonInstance(hoorseHome);
  assert.strictEqual(successor?.pid, app.after, "the lock should name the successor");
  assert.strictEqual(successor.startedAt, launch.startedAt, "the successor keeps the launch");

  const cli = await runLocalHoorse(
    ["daemon", "restart", "--home", hoorseHome, "--timeout", "120", "--json"],
    env,
  );
  assert.strictEqual(cli.exitCode, 0, `restart should succeed: ${cli.stderr.toString()}`);
  const restarted: Record<string, unknown> = JSON.parse(cli.stdout.toString());
  assert.strictEqual(restarted.action, "restarted");
  assert.strictEqual("supervisorPid" in restarted, false);
  assert.strictEqual("previousWorkerPid" in restarted, false);
  assert.notStrictEqual(restarted.workerPid, app.after);
  const third = await readDaemonInstance(hoorseHome);
  assert(third, "the lock should name the daemon the CLI restart started");
  assert.strictEqual(third.pid, restarted.workerPid);
  assert.strictEqual(third.startedAt, launch.startedAt);

  const logs = await readCapturedDaemonLogs(hoorseHome, "");
  assert(
    logs.includes('"msg":"Lifecycle intent dispatched"') &&
      logs.includes('"reason":"settings_update"'),
    `restart should log its reason, logs:\n${logs}`,
  );
  assert(logs.includes('"msg":"Started the next daemon"'), `logs:\n${logs}`);
  assert(logs.includes("Server closed"), `restart should drain first, logs:\n${logs}`);
  assert(!logs.includes("exited abnormally"), `a restart is no crash, logs:\n${logs}`);

  const stopped = await runLocalHoorse(["daemon", "stop", "--home", hoorseHome, "--json"], env);
  assert.strictEqual(stopped.exitCode, 0, `stop should succeed: ${stopped.stderr.toString()}`);
  assert.strictEqual(await readDaemonInstance(hoorseHome), null);
}, 240_000);

/** `daemon start` with an uncaught error thrown in each daemon `crashAfterMs` after it starts listening. */
async function startCrashingDaemon(prefix: string, crashAfterMs: number) {
  const port = await getAvailablePort();
  const hoorseHome = await testDirectory(prefix);
  const preload = join(hoorseHome, "crash.js");
  // The CLI loads it too and ignores it; each successor inherits it with the environment.
  await writeFile(
    preload,
    `import { readFileSync } from "node:fs";
if (process.argv.some((arg) => arg.endsWith("daemon-process.ts"))) {
  const listeningAt = { at: 0 };
  const timer = setInterval(() => {
    let lock = null;
    try {
      lock = JSON.parse(readFileSync(${JSON.stringify(join(hoorseHome, "hoorse.pid"))}, "utf8"));
    } catch {}
    if (lock?.pid !== process.pid || !lock.listen) return;
    listeningAt.at ||= performance.now();
    if (performance.now() - listeningAt.at < ${crashAfterMs}) return;
    clearInterval(timer);
    throw new Error("test crash");
  }, 100);
  timer.unref();
}
`,
  );
  const env = testDaemonEnv(hoorseHome, port, { BUN_OPTIONS: `--preload=${preload}` });
  await writeFile(
    join(hoorseHome, "config.json"),
    `${JSON.stringify({ version: 1, daemon: { listen: `127.0.0.1:${port}` } })}\n`,
  );
  const started = await runLocalHoorse(
    ["daemon", "start", "--home", hoorseHome, "--timeout", "120", "--json"],
    env,
  );
  assert.strictEqual(started.exitCode, 0, `start should succeed: ${started.stderr.toString()}`);
  const launch = await readDaemonInstance(hoorseHome);
  assert(launch?.listen, "the started daemon should publish its endpoint");
  const leftLock = async (): Promise<{
    pid: number;
    startedAt: string;
    listen: string | null;
  }> => JSON.parse(await readFile(join(hoorseHome, "hoorse.pid"), "utf8"));
  return { hoorseHome, launch, leftLock };
}

const count = (text: string, part: string) => text.split(part).length - 1;

// Nothing restarts a crashed daemon `daemon start` launched, so it starts its successor: once.
test("25-daemon-restart relaunches a crashed daemon once, then leaves it down", async () => {
  const { hoorseHome, launch, leftLock } = await startCrashingDaemon("hoorse-crash-once-", 10_500);

  let successor = launch;
  await waitFor(
    async () => {
      const lock = await readDaemonInstance(hoorseHome);
      if (lock?.listen && lock.pid !== launch.pid) successor = lock;
      return successor !== launch;
    },
    READY_TIMEOUT_MS,
    "no daemon replaced the one that crashed",
  );
  assert.strictEqual(successor.startedAt, launch.startedAt, "the successor keeps the launch");
  await waitFor(() => !isProcessRunning(successor.pid), 60_000, "the successor never crashed");

  const left = await leftLock();
  assert.strictEqual(left.pid, successor.pid, "no third daemon took the lock");
  assert.notStrictEqual(left.listen, null, "a crash leaves the lock naming its endpoint");
  const logs = await readCapturedDaemonLogs(hoorseHome, "");
  assert.strictEqual(count(logs, '"msg":"Started the next daemon after a crash"'), 1, logs);
  assert.strictEqual(count(logs, '"msg":"Not starting the next daemon after a crash so soon"'), 1);
}, 240_000);

test("25-daemon-restart leaves a daemon that crashed soon after it started down", async () => {
  const { hoorseHome, launch, leftLock } = await startCrashingDaemon("hoorse-crash-loop-", 1_000);

  await waitFor(() => !isProcessRunning(launch.pid), 60_000, "the daemon never crashed");

  assert.strictEqual((await leftLock()).pid, launch.pid);
  const logs = await readCapturedDaemonLogs(hoorseHome, "");
  assert(logs.includes('"msg":"Not starting the next daemon after a crash so soon"'), logs);
  assert(!logs.includes("Started the next daemon"), logs);
}, 180_000);

// launchd runs `hoorse daemon run` and relaunches it when it exits with anything but 0.
test("25-daemon-restart exits for its service manager when it runs in the foreground", async () => {
  const port = await getAvailablePort();
  const hoorseHome = await testDirectory("hoorse-restart-foreground-");
  const cliRoot = join(import.meta.dirname, "..");
  let daemon: ChildProcess | null = null;
  let output = "";
  daemon = spawnTestProcess(process.execPath, ["../server/src/server/daemon-process.ts"], {
    cwd: cliRoot,
    env: testDaemonEnv(hoorseHome, port),
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemon.stdout?.on("data", (chunk) => (output = (output + chunk.toString()).slice(-8000)));
  daemon.stderr?.on("data", (chunk) => (output = (output + chunk.toString()).slice(-8000)));
  const child = daemon;
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
    child.once("exit", (code, signal) => resolve([code, signal])),
  );

  let lock = await readDaemonInstance(hoorseHome);
  await waitFor(
    async () => {
      lock = await readDaemonInstance(hoorseHome);
      return lock?.pid === daemon?.pid && Boolean(lock?.listen);
    },
    READY_TIMEOUT_MS,
    `daemon did not publish its endpoint in time:\n${output}`,
  );
  const client = new DaemonClient({
    url: `ws://${lock!.listen}/ws`,
    clientId: "daemon-restart-test",
    connectTimeoutMs: 5000,
  });
  try {
    await client.connect();
    await client.restartServer("settings_update");
  } finally {
    await client.close();
  }
  const [code, signal] = await exited;
  assert.strictEqual(signal, null, output);
  assert.strictEqual(code, 75, `a restart exits 75 for launchd, output:\n${output}`);
  // The lock stays, emptied, so a relaunch does not report the restart as a crash.
  const left: {
    pid: number;
    listen: string | null;
  } = JSON.parse(await readFile(join(hoorseHome, "hoorse.pid"), "utf8"));
  assert.strictEqual(left.pid, daemon.pid);
  assert.strictEqual(left.listen, null);
  const logs = await readCapturedDaemonLogs(hoorseHome, output);
  assert(
    logs.includes('"msg":"Exiting for the service manager to restart the daemon"'),
    `logs:\n${logs}`,
  );
}, 180_000);
