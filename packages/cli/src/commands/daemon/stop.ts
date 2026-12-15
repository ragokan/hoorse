import { Command } from "commander";
import { DaemonInstanceError, stopDaemonInstance } from "@hoorse/server/daemon-control";
import { withOutput, type CommandOptions } from "../../output/index.js";
import { addJsonAndDaemonHomeOptions } from "../../utils/command-options.js";
import { parseTimeoutMs } from "./local-daemon.js";

export function daemonStopCommand(): Command {
  return addJsonAndDaemonHomeOptions(new Command("stop").description("Stop the selected daemon"))
    .option("--timeout <seconds>", "Graceful exit deadline (default: 15)")
    .option("--force", "Permit forced local process cleanup")
    .option("--kill-timeout <seconds>", "Forced exit deadline (default: 3)")
    .option("--expected-pid <pid>", "Stop only this local launch (requires --expected-started-at)")
    .option("--expected-started-at <time>", "Stop only this local launch (requires --expected-pid)")
    .action(withOutput(runStopCommand));
}

export async function runStopCommand(options: CommandOptions, _command: Command) {
  const target = options.daemonTarget;
  const hasExpectedInstance =
    options.expectedPid !== undefined || options.expectedStartedAt !== undefined;
  let instance: { pid: number; startedAt: string } | undefined;
  if (hasExpectedInstance) {
    const pid = Number(options.expectedPid);
    const startedAt = options.expectedStartedAt;
    if (
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      typeof startedAt !== "string" ||
      !Number.isFinite(Date.parse(startedAt))
    )
      throw {
        code: "INVALID_OPTIONS",
        message: "--expected-pid and --expected-started-at require a valid identity.",
      };
    instance = { pid, startedAt };
  }
  const timeoutMs = parseTimeoutMs(options.timeout, 15_000);
  let result: { action: string; home: string; pid?: number | null; forced?: boolean };
  try {
    result = {
      ...(await stopDaemonInstance(target.home, {
        instance,
        force: options.force === true,
        timeoutMs,
        killTimeoutMs: parseTimeoutMs(options.killTimeout, 3_000),
      })),
      home: target.home,
    };
  } catch (error) {
    if (!instance || !(error instanceof DaemonInstanceError) || error.code !== "DAEMON_REPLACED")
      throw error;
    // A guarded stop is a no-op when another launcher owns the current instance.
    result = { action: "not_owned", home: target.home };
  }
  return {
    type: "single" as const,
    data: result,
    schema: {
      renderHuman: () => `${result.action.replaceAll("_", " ")}: ${target.home}`,
    },
  };
}
