import { runLocalHoorse } from "./helpers/local-cli.ts";
import { test } from "bun:test";
import assert from "node:assert";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createHostClient } from "@hoorse/client/node";
import { getAvailablePort } from "../../../test-utils/ports";
import { testDaemonEnv } from "./helpers/test-daemon.ts";
import { isProcessRunning, readDaemonStatus, waitFor } from "./helpers/process.ts";
import { spawnTestProcess, testDirectory } from "./helpers/cleanup.ts";

test("34-daemon-stop-stale-reachable", async () => {
  /**
   * Regression: `hoorse daemon stop` must leave a reachable daemon alone when the
   * selected home points at a dead daemon owner.
   */

  function findUnusedPid(): number {
    for (let pid = 999_999; pid > 900_000; pid--) {
      if (!isProcessRunning(pid)) {
        return pid;
      }
    }
    throw new Error("Unable to find unused pid for stale pid fixture");
  }

  const port = await getAvailablePort();
  const hoorseHome = await testDirectory("hoorse-stop-stale-reachable-");
  // The reachable daemon belongs to another home: the selected home names it only in a stale lock.
  const otherHome = await testDirectory("hoorse-stop-stale-reachable-other-");
  const cliRoot = join(import.meta.dirname, "..");
  const host = `127.0.0.1:${port}`;
  const pidPath = join(hoorseHome, "hoorse.pid");
  const stalePid = findUnusedPid();

  let daemonProcess: ChildProcess | null = null;

  try {
    await writeFile(
      pidPath,
      `${JSON.stringify(
        {
          pid: stalePid,
          startedAt: new Date().toISOString(),
          hostname: "stale-daemon-fixture.local",
          uid: typeof process.getuid === "function" ? process.getuid() : undefined,
          listen: host,
        },
        null,
        2,
      )}\n`,
    );

    daemonProcess = spawnTestProcess(process.execPath, ["../server/src/server/daemon-process.ts"], {
      cwd: cliRoot,
      env: testDaemonEnv(otherHome, port),
      stdio: ["ignore", "pipe", "pipe"],
    });

    await waitFor(
      async () => {
        try {
          const client = createHostClient(host, {
            clientId: crypto.randomUUID(),
            connectTimeoutMs: 500,
            reconnect: { enabled: false },
          });
          try {
            await client.connect();
            return true;
          } finally {
            await client.close();
          }
        } catch {
          return false;
        }
      },
      120000,
      "unowned daemon did not become reachable in time",
    );

    const statusBeforeStop = await readDaemonStatus(hoorseHome);
    assert.strictEqual(
      statusBeforeStop.pid,
      null,
      "status should not claim a dead owner is running",
    );
    assert(daemonProcess.pid && isProcessRunning(daemonProcess.pid), "daemon should be running");

    const stopResult = await runLocalHoorse(
      ["daemon", "stop", "--home", String(hoorseHome), "--json"],
      { ...process.env, HOORSE_HOME: hoorseHome },
    );
    assert.strictEqual(
      stopResult.exitCode,
      0,
      `stop should succeed: ${stopResult.stderr.toString()}`,
    );
    const stopJson = JSON.parse(stopResult.stdout.toString()) as {
      action?: unknown;
      pid?: unknown;
      message?: unknown;
    };
    assert.strictEqual(stopJson.action, "not_running");
    assert.strictEqual(stopJson.pid, stalePid);
    assert(
      daemonProcess.pid && isProcessRunning(daemonProcess.pid),
      "stop must not contact the stale endpoint",
    );
    assert.strictEqual(existsSync(pidPath), false, "stale pid file should be removed after stop");
  } finally {
    if (daemonProcess?.pid && isProcessRunning(daemonProcess.pid)) {
      daemonProcess.kill("SIGTERM");
      await waitFor(
        () => !isProcessRunning(daemonProcess!.pid ?? -1),
        5000,
        "daemon cleanup timed out",
      ).catch(() => {
        daemonProcess?.kill("SIGKILL");
      });
    }

    await runLocalHoorse(["daemon", "stop", "--home", String(hoorseHome), "--force"], {
      ...process.env,
      HOORSE_HOME: hoorseHome,
    });
    await rm(hoorseHome, { recursive: true, force: true });
  }
}, 120_000);
