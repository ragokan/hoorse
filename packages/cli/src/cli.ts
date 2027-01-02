import { Command } from "commander";
import { createDaemonCommand } from "./commands/daemon/index.js";
import { startCommand as daemonStartCommand } from "./commands/daemon/start.js";
import { daemonStatusCommand } from "./commands/daemon/status.js";
import { daemonRestartCommand } from "./commands/daemon/restart.js";
import { cliIdentity, type CliIdentity } from "@hoorse/server/daemon-control";
import { defaultHome } from "./utils/daemon-target.js";
import { resolveCliVersion } from "./version.js";

const VERSION = resolveCliVersion();

/**
 * The beta daemon runs only while Hoorse Beta is open and shares production's OpenCode service.
 * These would print production's launchd label, or run a launchd-style deployment daemon that takes
 * its listen address and secrets from the environment.
 */
const BETA_REFUSED = new Set(["daemon service", "daemon run"]);

function commandPath(command: Command): string {
  const names: string[] = [];
  for (let current: Command | null = command; current?.parent; current = current.parent)
    names.unshift(current.name());
  return names.join(" ");
}

/** Refuses the commands above in `hoorse-beta` (UPDATE.md "Beta on studio"). */
function guardBeta(program: Command, identity: CliIdentity): void {
  program.hook("preAction", (_program, action) => {
    const name = commandPath(action);
    if (BETA_REFUSED.has(name))
      throw {
        code: "BETA_REFUSED",
        message: `${identity.name} has no ${name}: the beta daemon runs while Hoorse Beta is open, on production's OpenCode service.`,
      };
  });
}

/** Accepts `--home` given twice only when both name the same home. */
function sameHome(value: string, previous: string | undefined): string {
  if (previous !== undefined && previous !== value)
    throw { code: "TARGET_AMBIGUOUS", message: "Conflicting duplicate --home selectors." };
  return value;
}

/** A command's help lists the global options it takes. */
function listGlobalOptions(command: Command): void {
  command.configureHelp({ showGlobalOptions: true });
  command.commands.forEach(listGlobalOptions);
}

/**
 * The CLI as the binary it runs from: `cliIdentity` reads it from the executable. An in-process
 * test passes the identity it plays. Every command reads it with its global options, never from
 * the process.
 */
export function createCli(options: { identity?: CliIdentity } = {}): Command {
  const identity = options.identity ?? cliIdentity();
  const program = new Command();

  program
    .name(identity.name)
    .description("Hoorse CLI - manage the daemon")
    .version(VERSION, "-v, --version", "output the version number")
    .option("-o, --format <format>", "output format: table, json", "table")
    .option("--json", "output in JSON format (alias for --format json)")
    .option("--no-color", "disable colored output")
    .option("--home <path>", `Local daemon home (default: ${defaultHome(identity)})`, sameHome)
    // Top-level local daemon shortcuts
    .addCommand(daemonStartCommand())
    .addCommand(daemonStatusCommand())
    .addCommand(daemonRestartCommand())
    .addCommand(createDaemonCommand());

  program.setOptionValue("identity", identity);
  program.commands.forEach(listGlobalOptions);
  if (identity.channel === "beta") guardBeta(program, identity);
  return program;
}
