import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "bun:test";

import { acquirePidLock, getPidLockInfo, releasePidLock, updatePidLock } from "./pid-lock.js";

async function makeHome(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// A lock written by another daemon whose pid is alive (this process), optionally ten minutes old.
async function writeLiveLock(
  hoorseHome: string,
  options: { hostname: string; heartbeat?: true; stale?: true },
): Promise<void> {
  const pidPath = join(hoorseHome, "hoorse.pid");
  await writeFile(
    pidPath,
    JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      hostname: options.hostname,
      uid: process.getuid?.() ?? 0,
      listen: "127.0.0.1:3737",
      ...(options.heartbeat ? { heartbeat: true } : {}),
    }),
  );
  if (options.stale) {
    const staleTime = new Date(Date.now() - 10 * 60_000);
    await utimes(pidPath, staleTime, staleTime);
  }
}

// The PID of a process that has exited.
async function deadPid(): Promise<number> {
  const child = Bun.spawn(["true"]);
  await child.exited;
  return child.pid;
}

describe("pid-lock ownership", () => {
  test("writes and releases lock for explicit owner pid", async () => {
    const parent = await makeHome("hoorse-pid-lock-owner-");
    const hoorseHome = join(parent, "home");
    const ownerPid = process.pid + 10_000;

    await acquirePidLock(hoorseHome, null, { ownerPid });

    expect((await stat(hoorseHome)).mode & 0o777).toBe(0o700);

    const lock = await getPidLockInfo(hoorseHome);
    expect(lock?.pid).toBe(ownerPid);
    expect(lock?.listen).toBeNull();
    expect("heartbeat" in lock!).toBe(false);

    await updatePidLock(hoorseHome, { listen: "127.0.0.1:3737", serverId: "srv" }, { ownerPid });

    const updatedLock = await getPidLockInfo(hoorseHome);
    expect(updatedLock?.listen).toBe("127.0.0.1:3737");

    await releasePidLock(hoorseHome, { ownerPid: ownerPid + 1 });
    const lockAfterWrongOwnerRelease = await getPidLockInfo(hoorseHome);
    expect(lockAfterWrongOwnerRelease?.pid).toBe(ownerPid);

    await releasePidLock(hoorseHome, { ownerPid });
    const lockAfterOwnerRelease = await getPidLockInfo(hoorseHome);
    expect(lockAfterOwnerRelease).toBeNull();
  });

  test.each([
    { name: "a stale heartbeat lock", heartbeat: true, stale: true },
    { name: "a stale lock written by a pre-heartbeat daemon", stale: true },
    { name: "a fresh heartbeat lock", heartbeat: true },
  ] as const)("keeps $name while its recorded pid is alive", async (variant) => {
    const hoorseHome = await makeHome("hoorse-pid-lock-live-");
    await writeLiveLock(hoorseHome, { hostname: "old-host", ...variant });

    await expect(
      acquirePidLock(hoorseHome, null, { ownerPid: process.pid + 10_000 }),
    ).rejects.toThrow("Another Hoorse daemon is already running");

    const lock = await getPidLockInfo(hoorseHome);
    expect(lock).toMatchObject({ pid: process.pid, listen: "127.0.0.1:3737" });
  });

  test("starts over an empty lock file left by a daemon killed before writing it", async () => {
    const hoorseHome = await makeHome("hoorse-pid-lock-empty-");
    const ownerPid = process.pid + 10_000;
    await writeFile(join(hoorseHome, "hoorse.pid"), "");

    await expect(getPidLockInfo(hoorseHome)).resolves.toBeNull();
    await acquirePidLock(hoorseHome, null, { ownerPid });

    const lock = await getPidLockInfo(hoorseHome);
    expect(lock?.pid).toBe(ownerPid);
  });

  test("returns the lock of a daemon that died serving, and nothing for one that never listened", async () => {
    const hoorseHome = await makeHome("hoorse-pid-lock-abandoned-");
    const dead = await deadPid();
    const abandoned = {
      pid: dead,
      startedAt: new Date().toISOString(),
      hostname: "old-host",
      uid: process.getuid?.() ?? 0,
      listen: "127.0.0.1:3737",
    };
    await writeFile(join(hoorseHome, "hoorse.pid"), JSON.stringify(abandoned));

    await expect(acquirePidLock(hoorseHome, null, { ownerPid: process.pid })).resolves.toEqual(
      abandoned,
    );
    await releasePidLock(hoorseHome, { ownerPid: process.pid });
    await expect(acquirePidLock(hoorseHome, null, { ownerPid: process.pid })).resolves.toBeNull();
  });

  // A daemon that relaunches itself starts its successor, then exits. The successor keeps the
  // launch's startedAt, which is how the desktop app recognises the daemon it started.
  test("a successor waits for the daemon it replaces to exit, then takes its lock and startedAt", async () => {
    const hoorseHome = await makeHome("hoorse-pid-lock-handoff-");
    const previous = Bun.spawn(["sleep", "0.3"]);
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    await writeFile(
      join(hoorseHome, "hoorse.pid"),
      JSON.stringify({
        pid: previous.pid,
        startedAt,
        hostname: "host",
        uid: process.getuid?.() ?? 0,
        listen: null,
      }),
    );

    const ownerPid = process.pid;
    await expect(
      acquirePidLock(hoorseHome, null, { ownerPid, replaces: previous.pid }),
    ).resolves.toBeNull();

    expect(previous.exitCode).toBe(0);
    await expect(getPidLockInfo(hoorseHome)).resolves.toMatchObject({ pid: ownerPid, startedAt });
  });

  test("a successor does not take the lock of a daemon it does not replace", async () => {
    const hoorseHome = await makeHome("hoorse-pid-lock-handoff-other-");
    await writeLiveLock(hoorseHome, { hostname: "host" });

    await expect(
      acquirePidLock(hoorseHome, null, { ownerPid: process.pid + 10_000, replaces: 1 }),
    ).rejects.toThrow("Another Hoorse daemon is already running");
  });

  test("keeps a lock file whose contents cannot be read as a lock", async () => {
    const hoorseHome = await makeHome("hoorse-pid-lock-unparseable-");
    const pidPath = join(hoorseHome, "hoorse.pid");
    await writeFile(pidPath, JSON.stringify({ pid: "unknown" }));

    await expect(
      acquirePidLock(hoorseHome, null, { ownerPid: process.pid + 10_000 }),
    ).rejects.toThrow("Cannot read daemon state");

    await expect(readFile(pidPath, "utf-8")).resolves.toBe(JSON.stringify({ pid: "unknown" }));
  });
});
