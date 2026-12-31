import { Command } from "commander";
import { field } from "@hoorse/protocol/guards";
import {
  readDaemonInstance,
  isSameDaemonInstance,
  DaemonInstanceError,
} from "@hoorse/server/daemon-control";

import { connectToDaemon } from "../../utils/client.js";
import { withOutput, type CommandOptions } from "../../output/index.js";
import { addJsonAndDaemonHomeOptions } from "../../utils/command-options.js";
import { describeDaemonTarget } from "../../utils/daemon-target.js";
import { parseTimeoutMs, rejectRemovedLaunchFlags } from "./local-daemon.js";

// A restarting daemon exits and launchd, the dev runner or the daemon itself starts the next one.
// launchd waits out its throttle first, so this allows longer than that before it gives up.
const RELAUNCH_GRACE_MS = 15_000;

export function daemonRestartCommand(): Command {
  return rejectRemovedLaunchFlags(
    addJsonAndDaemonHomeOptions(new Command("restart").description("Restart the selected daemon")),
  )
    .option("--timeout <seconds>", "Replacement readiness deadline (default: 600)")
    .action(withOutput(runRestartCommand));
}

async function runRestartCommand(options: CommandOptions, _command: Command) {
  const target = options.daemonTarget;
  const deadline = Date.now() + parseTimeoutMs(options.timeout);
  const remaining = () => Math.max(1, deadline - Date.now());

  const instance = await readDaemonInstance(target.home);
  if (!instance)
    throw new DaemonInstanceError(
      "DAEMON_NOT_RUNNING",
      `Daemon is not running for ${target.home}.`,
    );
  const client = await connectToDaemon({
    target,
    identity: options.identity,
    instance,
    timeout: remaining(),
  });
  let previousPid: number;
  const serverId = client.getLastServerInfoMessage()?.serverId;
  let acknowledged = false;
  try {
    previousPid = (await client.getDaemonStatus({ timeout: remaining() })).pid;
    const current = await readDaemonInstance(target.home);
    if (!current || !isSameDaemonInstance(instance, current))
      throw new DaemonInstanceError(
        "DAEMON_REPLACED",
        `Daemon exited or was replaced for ${target.home}.`,
      );
    try {
      await client.restartServer("cli_restart", undefined, {
        timeout: remaining(),
      });
      acknowledged = true;
    } catch (error) {
      if (!isReconnectFailure(error)) throw error;
    }
  } finally {
    await client.close();
  }
  const replacementPid = await waitForReplacement({
    options,
    previousPid,
    serverId,
    deadline,
    acknowledged,
  });
  return {
    type: "single" as const,
    data: {
      action: "restarted",
      target: describeDaemonTarget(target),
      workerPid: replacementPid,
      acknowledged,
    },
    schema: {
      renderHuman: () =>
        `Restarted daemon ${previousPid} → ${replacementPid} at ${describeDaemonTarget(target)}.`,
    },
  };
}

/** Waits for a ready daemon with the same server identity in another process, and returns its PID. */
async function waitForReplacement(input: {
  options: CommandOptions;
  previousPid: number;
  serverId: string | undefined;
  deadline: number;
  acknowledged: boolean;
}): Promise<number> {
  const { options, previousPid, serverId, deadline } = input;
  const target = options.daemonTarget;
  const remaining = () => Math.max(1, deadline - Date.now());
  let lastError: unknown = "No replacement daemon observed";
  // When the restarting daemon was first seen gone with no successor in its place.
  let goneSince: number | null = null;
  while (Date.now() < deadline) {
    const current = await readDaemonInstance(target.home);
    if (!current || current.pid === previousPid) {
      goneSince = current ? null : (goneSince ?? Date.now());
      if (goneSince !== null && Date.now() - goneSince >= RELAUNCH_GRACE_MS)
        throw {
          code: "RESTART_NOT_CONFIRMED",
          message: `Daemon ${previousPid} exited and nothing relaunched it for ${describeDaemonTarget(target)}. Start it with: hoorse daemon start --home ${JSON.stringify(target.home)}`,
        };
      await Bun.sleep(Math.min(100, remaining()));
      continue;
    }
    goneSince = null;
    try {
      const replacement = await connectToDaemon({
        target,
        identity: options.identity,
        instance: current,
        timeout: Math.min(1_000, remaining()),
      });
      try {
        if (replacement.getLastServerInfoMessage()?.serverId !== serverId)
          throw new Error("Connected peer identity changed");
        const status = await replacement.getDaemonStatus({ timeout: remaining() });
        if (status.pid !== previousPid) return status.pid;
      } finally {
        await replacement.close();
      }
    } catch (error) {
      lastError = error;
      const code = field(error, "code");
      // The successor can itself be replaced or stop while this connects: look again.
      if (code !== "DAEMON_REPLACED" && code !== "DAEMON_NOT_RUNNING" && !isReconnectFailure(error))
        throw error;
    }
    await Bun.sleep(Math.min(100, remaining()));
  }
  throw {
    code: "RESTART_NOT_CONFIRMED",
    message: `Replacement was not confirmed for ${describeDaemonTarget(target)}. Restart acknowledged: ${input.acknowledged}. Last observation: ${String(lastError)}`,
  };
}

function isReconnectFailure(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    [
      "DAEMON_CONNECTION_LOST",
      "DAEMON_REQUEST_TIMEOUT",
      "DAEMON_UNREACHABLE",
      "DAEMON_NOT_READY",
    ].includes(String(error.code)),
  );
}
