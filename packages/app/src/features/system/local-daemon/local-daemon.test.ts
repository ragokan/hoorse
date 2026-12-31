// The controller over fake deps.
// Not covered: the two tests that run the real CLI and server source ("preserves configured service
// mode … at desktop startup", "guards the real CLI stop against a …"): they spawn the CLI and server
// packages with Bun, which an NSH test can't. The CLI's own guard lives in the CLI; the args the app
// sends it are checked below and against the fake Mac (dev/local-daemon.test.tsx).
//   nsh test -j 1 src/features/system/local-daemon/local-daemon.test.ts
import { describe, expect, test } from "nsh/test";
import type { DaemonLock } from "./daemon-lock";
import {
  createLocalDaemon,
  type LocalDaemonDeps,
  type LocalDaemonStatus,
  type OwnerRecord,
} from "./local-daemon";

const HOME = "/home/test/.hoorse";
const NOW = Date.parse("2026-10-30T12:00:00.000Z");

function lockAt(
  pid: number,
  startedAt: string,
  listen: string | null = "0.0.0.0:3737",
): DaemonLock {
  return { pid, startedAt, listen, serverId: listen ? "srv_test" : null };
}

interface CliCall {
  args: string[];
  timeoutMs: number;
}

interface World {
  lock: DaemonLock | null;
  /** The lock a daemon that exited without removing it left behind: a crash, or a restart in flight. */
  left: DaemonLock | null;
  clock: number;
  owner: OwnerRecord | null;
  cli: CliCall[];
  statuses: LocalDaemonStatus[];
  deps: LocalDaemonDeps;
  /** The main PID the OS service manager reports for the installed Hoorse service, or null. */
  servicePid: number | null;
  serviceReads: number;
  /** The intervals running now, by their period. */
  timers: { ms: number; run: () => Promise<void> }[];
  /** One tick of every running interval: nothing happens without one. */
  tick(): Promise<void>;
}

function createWorld(
  input: {
    lock?: DaemonLock | null;
    owner?: OwnerRecord | null;
    binary?: string | null;
    refusal?: string | null;
    servicePid?: number | null;
    onCli?: (args: string[], world: World) => unknown;
  } = {},
): World {
  const world: World = {
    lock: input.lock ?? null,
    left: null,
    clock: NOW,
    owner: input.owner ?? null,
    cli: [],
    statuses: [],
    deps: null as unknown as LocalDaemonDeps,
    servicePid: input.servicePid ?? null,
    serviceReads: 0,
    timers: [],
    tick: async () => {
      for (const timer of [...world.timers]) await timer.run();
    },
  };
  const onCli =
    input.onCli ??
    ((args: string[], current: World) => {
      if (args[0] === "daemon" && args[1] === "config") return { action: "saved" };
      if (args[0] === "daemon" && args[1] === "start") {
        current.lock = lockAt(4242, new Date(current.clock + 300).toISOString());
        return { action: "started", pid: 4242, listen: "0.0.0.0:3737" };
      }
      if (args[0] === "daemon" && args[1] === "stop") {
        current.lock = null;
        return { action: "stopped" };
      }
      throw new Error(`unexpected ${args.join(" ")}`);
    });
  world.deps = {
    home: HOME,
    readLock: async () => world.lock,
    readLockFile: async () => {
      if (world.lock) return { ...world.lock, alive: true };
      return world.left && { ...world.left, alive: false };
    },
    resolveBinary: async () => (input.binary === undefined ? "/bin/hoorse" : input.binary),
    runCli: async ({ args, timeoutMs }) => {
      world.cli.push({ args, timeoutMs });
      return onCli(args, world);
    },
    checkStartable: async () => input.refusal ?? null,
    readServicePid: async () => {
      world.serviceReads++;
      return world.servicePid;
    },
    owners: {
      read: async () => world.owner,
      write: async (record) => {
        world.owner = record;
      },
    },
    now: () => world.clock,
    every: (ms, run) => {
      const timer = { ms, run };
      world.timers.push(timer);
      return () => {
        world.timers = world.timers.filter((other) => other !== timer);
      };
    },
    onStatus: (status) => world.statuses.push(status),
  };
  return world;
}

function commands(world: World): string[] {
  return world.cli.map((call) => call.args.slice(0, 2).join(" "));
}

describe("local daemon", () => {
  test("starts a daemon when none runs and records it as the app's", async () => {
    const world = createWorld();
    const daemon = createLocalDaemon(world.deps);

    const status = await daemon.ensureRunning();

    expect(status).toEqual({
      state: "running",
      startedBy: "app",
      pid: 4242,
      listen: "0.0.0.0:3737",
      serverId: "srv_test",
    });
    expect(world.cli[0]?.args).toEqual([
      "daemon",
      "start",
      "--home",
      HOME,
      "--timeout",
      "60",
      "--json",
    ]);
    expect(world.owner).toEqual({
      home: HOME,
      spawnedAt: new Date(NOW).toISOString(),
      daemon: { pid: 4242, startedAt: new Date(NOW + 300).toISOString() },
    });
    expect(world.statuses.map((entry) => entry.state)).toEqual(["starting", "running"]);
    expect(daemon.mayOwnDaemon()).toBe(true);
  });

  test("uses a daemon it didn't start and never stops it", async () => {
    const world = createWorld({ lock: lockAt(77, "2026-10-30T08:00:00.000Z") });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toMatchObject({ state: "running", startedBy: "other" });
    expect(daemon.mayOwnDaemon()).toBe(false);
    expect(await daemon.stopOwned()).toBe("not_owned");
    expect(world.cli).toEqual([]);
    expect(world.lock?.pid).toBe(77);
  });

  describe("a daemon the installed OS service runs", () => {
    test("is the service's, used as is and never stopped", async () => {
      const world = createWorld({
        lock: lockAt(77, "2026-10-30T08:00:00.000Z"),
        servicePid: 77,
      });
      const daemon = createLocalDaemon(world.deps);

      expect(await daemon.ensureRunning()).toMatchObject({
        state: "running",
        startedBy: "service",
        pid: 77,
      });
      expect(await daemon.status()).toMatchObject({ state: "running", startedBy: "service" });
      expect(daemon.mayOwnDaemon()).toBe(false);
      expect(await daemon.stopOwned()).toBe("not_owned");
      expect(world.cli).toEqual([]);
      expect(world.lock?.pid).toBe(77);
    });

    test("says so while the service's daemon is still starting", async () => {
      const world = createWorld({
        lock: lockAt(77, "2026-10-30T08:00:00.000Z", null),
        servicePid: 77,
      });

      expect(await createLocalDaemon(world.deps).status()).toEqual({
        state: "starting",
        startedBy: "service",
      });
    });

    test("stays a stray daemon when the service runs a different process", async () => {
      const world = createWorld({
        lock: lockAt(77, "2026-10-30T08:00:00.000Z"),
        servicePid: 5000,
      });

      expect(await createLocalDaemon(world.deps).ensureRunning()).toMatchObject({
        startedBy: "other",
      });
    });

    test("stays a stray daemon when the service manager can't be asked", async () => {
      const world = createWorld({ lock: lockAt(77, "2026-10-30T08:00:00.000Z") });
      world.deps.readServicePid = async () => {
        throw new Error("launchctl: command not found");
      };

      expect(await createLocalDaemon(world.deps).status()).toMatchObject({ startedBy: "other" });
    });

    test("stays the app's when the app started it, without asking the service manager", async () => {
      const world = createWorld({ servicePid: 4242 });
      const daemon = createLocalDaemon(world.deps);

      expect(await daemon.ensureRunning()).toMatchObject({ startedBy: "app", pid: 4242 });
      expect(await daemon.status()).toMatchObject({ startedBy: "app" });
      expect(world.serviceReads).toBe(0);
    });

    test("asks the service manager once per daemon, and again for a restarted one", async () => {
      const world = createWorld({
        lock: lockAt(77, "2026-10-30T08:00:00.000Z"),
        servicePid: 77,
      });
      const daemon = createLocalDaemon(world.deps);

      await daemon.status();
      await daemon.status();
      expect(world.serviceReads).toBe(1);

      world.lock = lockAt(88, "2026-10-30T09:00:00.000Z");
      world.servicePid = 88;
      expect(await daemon.status()).toMatchObject({ startedBy: "service", pid: 88 });
      expect(world.serviceReads).toBe(2);

      // The service went away and a stray start took over the home.
      world.lock = lockAt(99, "2026-10-30T10:00:00.000Z");
      world.servicePid = null;
      expect(await daemon.status()).toMatchObject({ startedBy: "other", pid: 99 });
    });
  });

  test("adopts the daemon an earlier launch started, then stops it on quit", async () => {
    const startedAt = "2026-10-30T09:00:00.000Z";
    const world = createWorld({
      lock: lockAt(500, startedAt),
      owner: {
        home: HOME,
        spawnedAt: "2026-10-30T08:59:59.000Z",
        daemon: { pid: 500, startedAt },
      },
    });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toMatchObject({ state: "running", startedBy: "app" });
    expect(await daemon.stopOwned()).toBe("stopped");
    expect(world.cli.map((call) => call.args)).toEqual([
      [
        "daemon",
        "stop",
        "--home",
        HOME,
        "--expected-pid",
        "500",
        "--expected-started-at",
        startedAt,
        "--timeout",
        "15",
        "--json",
      ],
    ]);
    expect(world.owner).toBeNull();
    expect(world.statuses.at(-1)).toEqual({ state: "stopped" });
  });

  test("treats a reused PID as someone else's daemon", async () => {
    const world = createWorld({
      lock: lockAt(500, "2026-10-30T10:00:00.000Z"),
      owner: {
        home: HOME,
        spawnedAt: "2026-10-30T08:59:59.000Z",
        daemon: { pid: 500, startedAt: "2026-10-30T09:00:00.000Z" },
      },
    });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toMatchObject({ startedBy: "other" });
    expect(world.owner).toBeNull();
    expect(await daemon.stopOwned()).toBe("not_owned");
    expect(world.cli).toEqual([]);
  });

  test("names the beta's own stop command for a daemon it didn't start, never launchd's", async () => {
    const world = createWorld({ lock: lockAt(700, "2026-10-30T10:00:00.000Z") });
    const command = 'hoorse-beta daemon stop --home "/home/test/.hoorse-beta"';
    const beta = createLocalDaemon({ ...world.deps, strayStopCommands: [command] });

    expect(await beta.status()).toMatchObject({ startedBy: "other", stopCommands: [command] });
    expect("stopCommands" in (await createLocalDaemon(world.deps).status())).toBe(false);
  });

  test("adopts a daemon whose start the last launch didn't see finish", async () => {
    const world = createWorld({
      lock: lockAt(600, "2026-10-30T09:00:01.500Z"),
      owner: { home: HOME, spawnedAt: "2026-10-30T09:00:00.000Z", daemon: null },
    });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toMatchObject({ startedBy: "app", pid: 600 });
    expect(world.owner?.daemon).toEqual({ pid: 600, startedAt: "2026-10-30T09:00:01.500Z" });
  });

  test("doesn't adopt a daemon started long after an unfinished start", async () => {
    const world = createWorld({
      lock: lockAt(600, "2026-10-30T09:10:00.000Z"),
      owner: { home: HOME, spawnedAt: "2026-10-30T09:00:00.000Z", daemon: null },
    });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toMatchObject({ startedBy: "other" });
    expect(world.owner).toBeNull();
  });

  test("gives a daemon another launcher started first back to that launcher", async () => {
    const world = createWorld({
      onCli: (args, current) => {
        if (args[1] === "config") return { action: "saved" };
        current.lock = lockAt(900, new Date(NOW + 100).toISOString());
        return { action: "already_running", pid: 900 };
      },
    });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toMatchObject({ startedBy: "other", pid: 900 });
    expect(world.owner).toBeNull();
    expect(daemon.mayOwnDaemon()).toBe(false);
  });

  test("keeps a daemon whose start gave up waiting for it", async () => {
    const world = createWorld({
      onCli: (args, current) => {
        if (args[1] === "config") return { action: "saved" };
        current.lock = lockAt(4243, new Date(NOW + 200).toISOString(), null);
        throw new Error("Daemon PID 4243 remains running but is not ready for /home/test/.hoorse.");
      },
    });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toEqual({ state: "starting", startedBy: "app" });
    expect(world.owner?.daemon?.pid).toBe(4243);
  });

  test("reports the first line of a failed start and records nothing", async () => {
    const world = createWorld({
      onCli: () => {
        throw new Error("Daemon failed to start (exit 1). Logs: /x/daemon.log\nline one\nline two");
      },
    });
    const daemon = createLocalDaemon(world.deps);

    expect(await daemon.ensureRunning()).toEqual({
      state: "failed",
      message: "Daemon failed to start (exit 1). Logs: /x/daemon.log",
    });
    expect(await daemon.status()).toMatchObject({ state: "failed" });
    expect(world.owner).toBeNull();
    expect(daemon.mayOwnDaemon()).toBe(false);
  });

  test("fails without a binary or when the start is refused, and runs nothing", async () => {
    const missing = createWorld({ binary: null });
    const missingStatus = await createLocalDaemon(missing.deps).ensureRunning();
    expect(missingStatus.state).toBe("failed");
    expect(missingStatus.state === "failed" && missingStatus.message).toContain("couldn't find the hoorse binary");
    const refused = createWorld({ refusal: "no password" });
    expect(await createLocalDaemon(refused.deps).ensureRunning()).toEqual({
      state: "failed",
      message: "no password",
    });
    expect([...missing.cli, ...refused.cli]).toEqual([]);
  });

  test("starts once when launch and the setting both ask", async () => {
    const world = createWorld();
    const daemon = createLocalDaemon(world.deps);

    const [first, second] = await Promise.all([daemon.ensureRunning(), daemon.ensureRunning()]);

    expect(first).toEqual(second);
    expect(commands(world)).toEqual(["daemon start"]);
  });

  test("forgets its daemon when released and leaves it running", async () => {
    const world = createWorld();
    const daemon = createLocalDaemon(world.deps);
    await daemon.ensureRunning();

    await daemon.release();

    expect(world.timers).toEqual([]);
    expect(world.owner).toBeNull();
    expect(daemon.mayOwnDaemon()).toBe(false);
    expect(await daemon.stopOwned()).toBe("not_owned");
    expect(world.lock?.pid).toBe(4242);
    expect(world.statuses.at(-1)).toMatchObject({ state: "running", startedBy: "other" });
  });

  // A daemon `hoorse daemon start` launched relaunches itself on a restart, from the phone too.
  test("follows the daemon it started through a restart, then stops the successor on quit", async () => {
    const world = createWorld();
    const daemon = createLocalDaemon(world.deps);
    await daemon.ensureRunning();
    const startedAt = new Date(NOW + 300).toISOString();
    world.lock = lockAt(4343, startedAt);

    expect(await daemon.status()).toMatchObject({ startedBy: "app", pid: 4343 });
    expect(world.owner?.daemon).toEqual({ pid: 4343, startedAt });
    expect(await daemon.stopOwned()).toBe("stopped");
    expect(world.cli.at(-1)?.args).toContain("4343");
  });

  test("checks for a crash only while it owns a daemon, every 5 s", async () => {
    // Nothing runs, then the installed service's daemon: neither is the app's to watch.
    const world = createWorld({ lock: lockAt(100, new Date(NOW).toISOString()), servicePid: 100 });
    const daemon = createLocalDaemon(world.deps);
    await daemon.status();
    await daemon.ensureRunning();
    expect(world.timers).toEqual([]);

    world.lock = null;
    await daemon.ensureRunning();
    await daemon.status();
    expect(world.timers.map((timer) => timer.ms)).toEqual([5_000]);

    await daemon.stopOwned();
    expect(world.timers).toEqual([]);
  });

  describe("after the daemon it started exits", () => {
    /** The daemon dies and leaves its lock, as a crash does; `restarting` empties it first. */
    function exit(world: World, restarting = false) {
      const lock = world.lock!;
      world.left = restarting ? { ...lock, listen: null, serverId: null } : lock;
      world.lock = null;
    }

    test("starts it again after a crash", async () => {
      const world = createWorld();
      const daemon = createLocalDaemon(world.deps);
      await daemon.ensureRunning();
      exit(world);
      world.clock = NOW + 60_000;

      await world.tick();

      expect(commands(world)).toEqual(["daemon start", "daemon start"]);
      expect(world.owner?.daemon?.startedAt).toBe(new Date(NOW + 60_300).toISOString());
      expect(world.statuses.at(-1)).toMatchObject({ state: "running", startedBy: "app" });
    });

    // The daemon's own successor, after a restart or a crash, keeps the launch's startedAt.
    test("follows its successor and starts nothing", async () => {
      const world = createWorld();
      const daemon = createLocalDaemon(world.deps);
      await daemon.ensureRunning();
      const startedAt = world.lock!.startedAt;
      exit(world, true);
      await world.tick();
      world.clock = NOW + 14_000;
      await world.tick();
      world.lock = lockAt(4343, startedAt);

      await world.tick();

      expect(commands(world)).toEqual(["daemon start"]);
      expect(world.owner?.daemon).toEqual({ pid: 4343, startedAt });
      expect(world.statuses.at(-1)).toMatchObject({ startedBy: "app", pid: 4343 });
    });

    test("starts it again when no successor takes the lock within 15 s", async () => {
      const world = createWorld();
      const daemon = createLocalDaemon(world.deps);
      await daemon.ensureRunning();
      exit(world, true);
      await world.tick();
      world.clock = NOW + 15_000;

      await world.tick();

      expect(commands(world)).toEqual(["daemon start", "daemon start"]);
    });

    test("leaves a stopped daemon, another launch's and a released one alone", async () => {
      const world = createWorld();
      const daemon = createLocalDaemon(world.deps);
      await daemon.ensureRunning();
      world.lock = null;
      await world.tick();
      world.left = lockAt(4343, "2026-10-30T13:00:00.000Z");
      await world.tick();
      world.lock = lockAt(4242, new Date(NOW + 300).toISOString());
      await daemon.release();
      exit(world);

      await world.tick();

      expect(commands(world)).toEqual(["daemon start"]);
    });

    test("waits longer after each crash that follows a relaunch", async () => {
      const world = createWorld();
      const daemon = createLocalDaemon(world.deps);
      await daemon.ensureRunning();
      const startsAt = async (at: number) => {
        world.clock = at;
        await world.tick();
        return commands(world).length - 1;
      };
      exit(world);
      expect(await startsAt(NOW)).toBe(1);
      exit(world);
      expect(await startsAt(NOW + 9_000)).toBe(1);
      expect(await startsAt(NOW + 10_000)).toBe(2);
      exit(world);
      expect(await startsAt(NOW + 69_000)).toBe(2);
      expect(await startsAt(NOW + 70_000)).toBe(3);
      exit(world);
      expect(await startsAt(NOW + 369_000)).toBe(3);
      expect(await startsAt(NOW + 370_000)).toBe(4);
      // Ten minutes up counts as recovered.
      exit(world);
      expect(await startsAt(NOW + 971_000)).toBe(5);
    });
  });

  test("doesn't stop a daemon that replaced the one it started", async () => {
    const world = createWorld();
    const daemon = createLocalDaemon(world.deps);
    await daemon.ensureRunning();
    world.lock = lockAt(4242, "2026-10-30T13:00:00.000Z");

    expect(await daemon.stopOwned()).toBe("not_owned");
    expect(commands(world)).toEqual(["daemon start"]);
  });
});
