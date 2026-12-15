import { Command, Option } from "commander";
import {
  resolveHoorseHome,
  startDaemonInstance,
  type CliIdentity,
} from "@hoorse/server/daemon-control";
import { commandIdentity } from "../../utils/command-options.js";
import { readPersistedConfig, resolveConfigFromPersisted } from "@hoorse/server/configuration";
import { daemonLaunchCommand } from "@hoorse/server/runtime";

/**
 * An `auto` daemon publishes loopback as its endpoint and also listens on the LAN and Tailscale
 * addresses, which `hoorse daemon status` lists. `start` drops HOORSE_LISTEN, so it passes no env.
 */
export function describeListening(input: {
  home: string;
  listen: string;
  env: NodeJS.ProcessEnv;
}): string {
  try {
    const persisted = readPersistedConfig(input.home, { defaultsIfMissing: true });
    const configured = resolveConfigFromPersisted(input.home, persisted, { env: input.env });
    if (configured.listen.trim().startsWith("auto:"))
      return `${input.listen} and its LAN and Tailscale addresses`;
  } catch {
    // An unreadable config only costs the hint; the daemon already started.
  }
  return input.listen;
}

export async function launchLocalDaemon(options: {
  home: string;
  /** The identity the CLI runs as (`commandIdentity`). */
  identity: CliIdentity;
  timeoutMs?: number;
  foreground?: boolean;
}) {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const launch = daemonLaunchCommand();
    return await startDaemonInstance({
      home: resolveHoorseHome({ HOORSE_HOME: options.home }),
      ...launch,
      env: process.env,
      mode: options.foreground ? "deployment" : "managed",
      foreground: options.foreground,
      timeoutMs: options.timeoutMs,
      signal: abort.signal,
      onReady: options.foreground
        ? (instance) =>
            process.stdout.write(
              `Listening on ${describeListening({ home: options.home, listen: instance.listen, env: process.env })} (PID ${instance.pid})\n`,
            )
        : undefined,
    });
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}

export function parseTimeoutMs(raw: unknown, fallback = 600_000): number {
  if (raw === undefined) return fallback;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0)
    throw { code: "INVALID_TIMEOUT", message: "Timeout must be a positive number of seconds." };
  return Math.ceil(seconds * 1000);
}

const REMOVED_LAUNCH_FLAGS: Record<string, string> = {
  "--port <port>": "daemon.listen",
  "--listen <listen>": "daemon.listen",
  "--hostnames <hosts>": "daemon.hostnames",
  "--allowed-hosts <hosts>": "daemon.hostnames",
  "--foreground": "",
};

export function rejectRemovedLaunchFlags(command: Command): Command {
  for (const flag of Object.keys(REMOVED_LAUNCH_FLAGS))
    command.addOption(new Option(flag).hideHelp());
  command.hook("preAction", () => {
    const cli = commandIdentity(command).name;
    for (const [flag, configPath] of Object.entries(REMOVED_LAUNCH_FLAGS)) {
      const name = new Option(flag).attributeName();
      if (command.getOptionValueSource(name) !== "cli") continue;
      throw {
        code: "REMOVED_LAUNCH_OPTION",
        message: `${flag.split(" ")[0]} was removed. ${configPath ? `Use ${cli} daemon config set ${configPath} <value> --home <path>, then start or restart.` : `Use ${cli} daemon run --home <path> for foreground deployment.`} Deployment environment overrides belong to ${cli} daemon run.`,
      };
    }
  });
  return command;
}
