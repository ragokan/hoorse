import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  cliIdentity,
  daemonLogPath,
  readDaemonInstance,
  startDaemonInstance,
  stopDaemonInstance,
} from "./daemon-instance.js";
import { acquirePidLock, getPidLockInfo, type PidLockInfo } from "./pid-lock.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

// The CLI and the daemon it starts read their channel from the binary they run, so no environment
// can give a beta daemon the stable rules.
test("a process's channel is its executable's name", () => {
  expect(
    [
      "/Users/me/.local/bin/hoorse-beta",
      "/tmp/dir with spaces/hoorse-beta",
      "/Users/me/.local/bin/hoorse",
      "/Users/me/.bun/bin/bun",
      "/tmp/hoorse-beta-old",
    ].map((executable) => cliIdentity(executable)),
  ).toEqual([
    { name: "hoorse-beta", channel: "beta" },
    { name: "hoorse-beta", channel: "beta" },
    { name: "hoorse", channel: "stable" },
    { name: "hoorse", channel: "stable" },
    { name: "hoorse", channel: "stable" },
  ]);
  // A run from source under Bun is the stable `hoorse`.
  expect(cliIdentity()).toEqual({ name: "hoorse", channel: "stable" });
});

// A process cannot have started before the machine booted, so a lock stamped
// before this boot names a PID that some unrelated process now holds.
function bootedAt(): number {
  return Date.now() - uptime() * 1000;
}

async function writeLock(hoorseHome: string, lock: PidLockInfo): Promise<void> {
  await writeFile(join(hoorseHome, "hoorse.pid"), JSON.stringify(lock));
}

function lockFor(pid: number, startedAt: Date): PidLockInfo {
  return {
    pid,
    startedAt: startedAt.toISOString(),
    hostname: "old-host",
    uid: process.getuid?.() ?? 0,
    listen: "127.0.0.1:3737",
  };
}

test("the daemon log path follows config.json when the schema rejects the rest of the file", async () => {
  const home = await mkdtemp(join(tmpdir(), "hoorse-log-path-"));
  using _removal = removeAfter(home);
  // The daemon writes its config error to the configured log, so a failed start must point
  // there and not at a default log that was never created.
  await writeFile(
    join(home, "config.json"),
    JSON.stringify({
      version: 1,
      daemon: { listen: 42 },
      log: { file: { path: "logs/custom.log" } },
    }),
  );
  expect(daemonLogPath(home)).toBe(join(home, "logs", "custom.log"));

  await writeFile(join(home, "config.json"), "{");
  expect(daemonLogPath(home)).toBe(join(home, "daemon.log"));
});

// A daemon nothing waits on relaunches itself on a restart, and Bun's own crash report, which no
// JavaScript handler sees, reaches the daemon log through its stderr.
test("a detached start marks the daemon detached and hands it the daemon log as stderr", async () => {
  const home = await mkdtemp(join(tmpdir(), "hoorse-detached-start-"));
  using _removal = removeAfter(home);
  const daemon = join(home, "daemon.ts");
  await writeFile(
    daemon,
    `process.stderr.write("panic: " + JSON.stringify(process.argv.slice(2)) + "\\n"); process.exit(3);`,
  );
  const start = startDaemonInstance({
    home,
    command: process.execPath,
    args: [daemon],
    env: process.env,
    mode: "managed",
    timeoutMs: 10_000,
  });
  await expect(start).rejects.toMatchObject({ code: "DAEMON_START_FAILED" });
  expect(await readFile(join(home, "daemon.log"), "utf8")).toBe('panic: ["--detached"]\n');
});

test("a daemon that dies of a signal is a failed start at once, with its exit status", async () => {
  const home = await mkdtemp(join(tmpdir(), "hoorse-signal-start-"));
  using _removal = removeAfter(home);
  const daemon = join(home, "daemon.ts");
  await writeFile(daemon, `process.kill(process.pid, "SIGKILL"); setTimeout(() => {}, 60_000);`);
  const start = startDaemonInstance({
    home,
    command: process.execPath,
    args: [daemon],
    env: process.env,
    mode: "managed",
    timeoutMs: 20_000,
  });
  await expect(start).rejects.toMatchObject({
    code: "DAEMON_START_FAILED",
    message: expect.stringContaining("exit 137"),
  });
});

test("a daemon command that cannot be launched is a failed start, with spawn's own error", async () => {
  const home = await mkdtemp(join(tmpdir(), "hoorse-missing-command-"));
  using _removal = removeAfter(home);
  const command = join(home, "no-such-daemon");
  await expect(
    startDaemonInstance({
      home,
      command,
      args: [],
      env: process.env,
      mode: "managed",
      timeoutMs: 20_000,
    }),
  ).rejects.toMatchObject({
    code: "DAEMON_START_FAILED",
    message: expect.stringMatching(/^Daemon failed to start \(ENOENT[^)]*no-such-daemon/),
  });
});

test("a foreground deployment replaces its launcher and preserves its environment and exit status", async () => {
  const home = await mkdtemp(join(tmpdir(), "hoorse-foreground-exec-"));
  const daemon = join(home, "daemon.ts");
  const launcher = join(home, "launcher.ts");
  await writeFile(
    daemon,
    `console.log(JSON.stringify({ pid: process.pid, home: process.env.HOORSE_HOME, listen: process.env.HOORSE_LISTEN })); process.exit(7);`,
  );
  await writeFile(
    launcher,
    `
    import { startDaemonInstance } from ${JSON.stringify(new URL("./daemon-instance.ts", import.meta.url).href)};
    await startDaemonInstance({ home: ${JSON.stringify(home)}, command: process.execPath, args: [${JSON.stringify(daemon)}], env: { ...process.env, HOORSE_LISTEN: "127.0.0.1:0" }, mode: "deployment", foreground: true });
  `,
  );
  const child = spawn(process.execPath, [launcher], {
    env: { ...process.env, HOORSE_HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.resume();
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    expect(JSON.parse(output)).toEqual({ pid: child.pid, home, listen: "127.0.0.1:0" });
    expect(code).toBe(7);
  } finally {
    child.kill("SIGKILL");
    await rm(home, { recursive: true, force: true });
  }
});

test("cancellation during foreground instance lookup never execs the daemon", async () => {
  const home = await mkdtemp(join(tmpdir(), "hoorse-foreground-abort-"));
  const marker = join(home, "unexpected-daemon");
  const daemon = join(home, "daemon.ts");
  const launcher = join(home, "launcher.ts");
  await writeFile(
    daemon,
    `await Bun.write(${JSON.stringify(marker)}, "started"); process.exit(7);`,
  );
  await writeFile(
    launcher,
    `
    import { startDaemonInstance } from ${JSON.stringify(new URL("./daemon-instance.ts", import.meta.url).href)};
    const abort = new AbortController();
    const pending = startDaemonInstance({ home: ${JSON.stringify(home)}, command: process.execPath, args: [${JSON.stringify(daemon)}], env: process.env, mode: "deployment", foreground: true, signal: abort.signal });
    abort.abort(new Error("cancelled_launch"));
    try { await pending; process.exit(9); } catch (error) {
      if (error.message !== "cancelled_launch") throw error;
    }
  `,
  );
  const child = spawn(process.execPath, [launcher], {
    env: { ...process.env, HOORSE_HOME: home },
    stdio: "ignore",
  });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    expect(code).toBe(0);
    expect(existsSync(marker)).toBe(false);
  } finally {
    child.kill("SIGKILL");
    await rm(home, { recursive: true, force: true });
  }
});

describe("daemon instance identity across a reboot", () => {
  let hoorseHome: string;
  let bystander: ChildProcess | undefined;

  beforeEach(async () => {
    hoorseHome = await mkdtemp(join(tmpdir(), "hoorse-daemon-instance-"));
  });

  afterEach(async () => {
    bystander?.kill("SIGKILL");
    bystander = undefined;
    await rm(hoorseHome, { recursive: true, force: true });
  });

  test("a lock stamped before this boot has no running owner", async () => {
    await writeLock(hoorseHome, lockFor(process.pid, new Date(bootedAt() - 60 * 60_000)));

    expect(await readDaemonInstance(hoorseHome)).toBeNull();
  });

  test("a daemon started during this boot still holds the lock", async () => {
    await writeLock(hoorseHome, lockFor(process.pid, new Date()));

    expect(await readDaemonInstance(hoorseHome)).toMatchObject({ pid: process.pid });
  });

  test("a new daemon takes over a lock stamped before this boot", async () => {
    await writeLock(hoorseHome, lockFor(process.pid, new Date(bootedAt() - 60 * 60_000)));

    await acquirePidLock(hoorseHome, null, { ownerPid: process.pid + 10_000 });

    expect(await getPidLockInfo(hoorseHome)).toMatchObject({ pid: process.pid + 10_000 });
  });

  test("stopping a lock stamped before this boot leaves the process holding that pid alone", async () => {
    // Records delivery rather than dying of it, so a signal cannot be missed by arriving late.
    const signalMarker = join(hoorseHome, "bystander-signalled");
    bystander = spawn(
      process.execPath,
      [
        "-e",
        `process.on("SIGTERM", () => require("node:fs").writeFileSync(${JSON.stringify(signalMarker)}, "SIGTERM"));` +
          `setTimeout(() => {}, 120_000);`,
      ],
      { stdio: "ignore" },
    );
    const bystanderPid = bystander.pid;
    if (bystanderPid === undefined) throw new Error("bystander process did not start");
    let exited = false;
    bystander.once("exit", () => {
      exited = true;
    });

    await writeLock(hoorseHome, lockFor(bystanderPid, new Date(bootedAt() - 60 * 60_000)));

    expect(await stopDaemonInstance(hoorseHome)).toMatchObject({ action: "not_running" });

    expect(existsSync(signalMarker)).toBe(false);
    expect(exited).toBe(false);
    await expect(readFile(join(hoorseHome, "hoorse.pid"), "utf-8")).rejects.toThrow(/ENOENT/);
  });
});

describe("stopping a daemon the lock names", () => {
  let hoorseHome: string;

  beforeEach(async () => {
    hoorseHome = await mkdtemp(join(tmpdir(), "hoorse-daemon-stop-guard-"));
  });

  afterEach(async () => {
    await rm(hoorseHome, { recursive: true, force: true });
  });

  // A lock file that names init or the stopping process itself is corrupt or edited. Obeying it
  // would signal init, or end the CLI that asked.
  test.skipIf(process.getuid?.() === 0)(
    "refuses a lock that names pid 1 or this process, and signals neither",
    async () => {
      const signalled: NodeJS.Signals[] = [];
      const record = (signal: NodeJS.Signals) => signalled.push(signal);
      // Records delivery rather than dying of it, so a signal cannot end this run.
      process.on("SIGTERM", record);
      try {
        for (const pid of [1, process.pid]) {
          await writeLock(hoorseHome, lockFor(pid, new Date()));
          await expect(stopDaemonInstance(hoorseHome, { timeoutMs: 300 })).rejects.toThrow(
            "Refusing to stop invalid daemon PID",
          );
          // The refusal leaves the lock as it was.
          expect(await getPidLockInfo(hoorseHome)).toMatchObject({ pid });
        }
        expect(signalled).toEqual([]);
      } finally {
        process.off("SIGTERM", record);
      }
    },
  );
});
