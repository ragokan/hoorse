import { runLocalHoorse } from "./helpers/local-cli.ts";
import { test } from "bun:test";
import assert from "node:assert";
import type { ChildProcess } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isProcessRunning, waitFor } from "./helpers/process.ts";
import { spawnTestProcess, testDirectory } from "./helpers/cleanup.ts";

test("33-daemon-stop-tree-kill", async () => {
  /**
   * Regression: forced daemon stop must kill descendants even when they started
   * their own process group. The pid lock still points at the daemon owner; the
   * child stays linked by PPID but would survive a process-group-only kill.
   */

  async function readPidFileNumber(filePath: string): Promise<number | null> {
    try {
      const raw = (await readFile(filePath, "utf-8")).trim();
      const pid = Number.parseInt(raw, 10);
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  }

  function killIfRunning(pid: number | null): void {
    if (!pid || !isProcessRunning(pid)) return;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ignore cleanup races
    }
  }

  const hoorseHome = await testDirectory("hoorse-stop-tree-kill-");
  const childPidPath = join(hoorseHome, "descendant.pid");
  let ownerProcess: ChildProcess | null = null;
  let descendantPid: number | null = null;

  try {
    await mkdir(hoorseHome, { recursive: true });

    ownerProcess = spawnTestProcess(
      Bun.which("node")!,
      [
        "-e",
        `
        const { spawn } = require("node:child_process");
        process.on("SIGTERM", () => {});
        const child = spawn(process.execPath, [
          "-e",
          ${JSON.stringify(`
            const fs = require("node:fs");
            process.on("SIGTERM", () => {});
            fs.writeFileSync(${JSON.stringify(childPidPath)}, String(process.pid));
            setInterval(() => {}, 1000);
          `)}
        ], { detached: true, stdio: "ignore" });
        child.unref();
        setInterval(() => {}, 1000);
      `,
      ],
      {
        stdio: "ignore",
      },
    );

    assert(ownerProcess.pid, "owner pid should exist");
    await writeFile(
      join(hoorseHome, "hoorse.pid"),
      JSON.stringify({
        pid: ownerProcess.pid,
        hostname: "test",
        uid: process.getuid?.() ?? -1,
        listen: "127.0.0.1:1",
        startedAt: new Date().toISOString(),
      }),
    );

    await waitFor(
      async () => {
        descendantPid = await readPidFileNumber(childPidPath);
        return (
          isProcessRunning(ownerProcess?.pid ?? -1) &&
          descendantPid !== null &&
          isProcessRunning(descendantPid)
        );
      },
      5000,
      "owner descendant did not become running in time",
      50,
    );

    const stopResult = await runLocalHoorse(
      [
        "daemon",
        "stop",
        "--home",
        String(hoorseHome),
        "--json",
        "--timeout",
        "1",
        "--force",
        "--kill-timeout",
        "2",
      ],
      { ...process.env, HOORSE_HOME: hoorseHome },
    );
    assert.strictEqual(
      stopResult.exitCode,
      0,
      `stop should succeed: ${stopResult.stderr.toString()}`,
    );
    const parsed = JSON.parse(stopResult.stdout.toString()) as {
      action?: unknown;
      forced?: unknown;
      reason?: unknown;
      message?: unknown;
    };
    assert.deepStrictEqual(
      {
        action: parsed.action,
        forced: parsed.forced,
      },
      {
        action: "stopped",
        forced: true,
      },
      `stop should report forced tree cleanup: ${stopResult.stdout.toString()}`,
    );

    const ownerPid = ownerProcess.pid;
    await waitFor(
      () => !isProcessRunning(ownerPid ?? -1) && !isProcessRunning(descendantPid ?? -1),
      5000,
      `owner (${ownerPid}) or descendant (${descendantPid}) survived forced stop`,
      50,
    );
  } finally {
    killIfRunning(ownerProcess?.pid ?? null);
    killIfRunning(descendantPid);
    await rm(hoorseHome, { recursive: true, force: true });
  }
}, 120_000);
