import { Command } from "commander";
import { daemonLogPath } from "@hoorse/server/daemon-control";
import { launchLocalDaemon, parseTimeoutMs, rejectRemovedLaunchFlags } from "./local-daemon.js";
import { withOutput, type CommandOptions } from "../../output.js";

export function startCommand(): Command {
  return rejectRemovedLaunchFlags(new Command("start"))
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
  return {
    action: result.spawned ? "started" : "already_running",
    home,
    pid: result.instance.pid,
    listen: result.instance.listen,
    logPath: daemonLogPath(home),
  };
}

export function daemonRunCommand(): Command {
  return rejectRemovedLaunchFlags(new Command("run"))
    .description("Run a local daemon in the foreground with deployment environment overrides")
    .action(
      // Prints no result: its stdout is the daemon's own log stream.
      withOutput(async (options: CommandOptions, _command: Command) => {
        await launchLocalDaemon({
          home: options.daemonTarget.home,
          identity: options.identity,
          foreground: true,
        });
      }),
    );
}
