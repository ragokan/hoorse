import { runLocalHoorse } from "./helpers/local-cli.ts";
import { test } from "bun:test";
import assert from "node:assert";
import type { ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";
import { isProcessRunning, waitFor } from "./helpers/process.ts";
import { spawnTestProcess, testDirectory } from "./helpers/cleanup.ts";

test("24-daemon-stop-ownership", async () => {
  /**
   * Regression: `hoorse daemon stop` must only act on daemon ownership state and
   * must not discover/kill processes via home-scoped `ps` command heuristics.
   */

  const hoorseHome = await testDirectory("hoorse-stop-ownership-");
  let decoyProcess: ChildProcess | null = null;

  try {
    decoyProcess = spawnTestProcess(
      Bun.which("node")!,
      [
        "-e",
        // Keep the process alive long enough for stop command assertions.
        "setInterval(() => {}, 1000)",
        "daemon-process.ts",
      ],
      {
        env: {
          ...process.env,
          HOORSE_HOME: hoorseHome,
        },
        stdio: "ignore",
      },
    );
    decoyProcess.unref();

    const decoyPid = decoyProcess.pid;
    assert(Number.isInteger(decoyPid) && (decoyPid ?? 0) > 0, "decoy pid should exist");
    await waitFor(
      () => isProcessRunning(decoyPid!),
      5000,
      `Process ${decoyPid!} did not become running in time`,
      50,
    );

    const stopResult = await runLocalHoorse(
      ["daemon", "stop", "--home", String(hoorseHome), "--json"],
      { ...process.env, HOORSE_HOME: hoorseHome },
    );
    assert.strictEqual(
      stopResult.exitCode,
      0,
      `stop should succeed: ${stopResult.stderr.toString()}`,
    );

    const parsed = JSON.parse(stopResult.stdout.toString()) as { action?: unknown };
    assert.strictEqual(
      parsed.action,
      "not_running",
      `stop should not target decoy process: ${stopResult.stdout.toString()}`,
    );
    assert(isProcessRunning(decoyPid!), "decoy process must remain alive after stop");
  } finally {
    if (decoyProcess?.pid && isProcessRunning(decoyProcess.pid)) {
      try {
        process.kill(decoyProcess.pid, "SIGTERM");
      } catch {
        // ignore
      }
      await Bun.sleep(100);
      if (isProcessRunning(decoyProcess.pid)) {
        try {
          process.kill(decoyProcess.pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }

    await runLocalHoorse(["daemon", "stop", "--home", String(hoorseHome), "--force"], {
      ...process.env,
      HOORSE_HOME: hoorseHome,
    });
    await rm(hoorseHome, { recursive: true, force: true });
  }
}, 120_000);
