import { addLocalDaemonOptions } from "../../utils/command-options.js";
import { Command } from "commander";
import { daemonLogPath } from "@hoorse/server/daemon-control";
import {
  describeListening,
  launchLocalDaemon,
  parseTimeoutMs,
  rejectRemovedLaunchFlags,
} from "./local-daemon.js";
import { withOutput, type CommandOptions } from "../../output/index.js";

export function startCommand(): Command {
  return rejectRemovedLaunchFlags(addLocalDaemonOptions(new Command("start")))
    .description("Start the local daemon from persistent configuration (local operation)")
    .option("--timeout <seconds>", "Readiness deadline (default: 600)")
    .action(withOutput(runStart));
}

async function runStart(options: CommandOptions, _command: Command) {
  const home = options.daemonTarget.home;
  const result = await launchLocalDaemon({
    home,
    identity: options.identity,
    timeoutMs: parseTimeoutMs(options.timeout),
  });
  const data = {
    action: result.spawned ? "started" : "already_running",
    home,
    pid: result.instance.pid,
    listen: result.instance.listen,
    logPath: daemonLogPath(home),
  };
  return {
    type: "single" as const,
    data,
    schema: {
      renderHuman: () =>
        `${result.spawned ? "Started" : "Already running"}: PID ${data.pid}${data.listen ? `, listening on ${describeListening({ home, listen: data.listen, env: {} })}` : ", not ready"}\nLogs: ${data.logPath}`,
    },
  };
}

export function daemonRunCommand(): Command {
  return rejectRemovedLaunchFlags(addLocalDaemonOptions(new Command("run")))
    .description("Run a local daemon in the foreground with deployment environment overrides")
    .action(
      withOutput(async (options: CommandOptions, _command: Command) => {
        const result = await launchLocalDaemon({
          home: options.daemonTarget.home,
          identity: options.identity,
          foreground: true,
        });
        return {
          type: "single" as const,
          data: { pid: result.instance.pid, action: result.spawned ? "exited" : "already_running" },
          schema: { renderHuman: () => "" },
        };
      }),
    );
}
