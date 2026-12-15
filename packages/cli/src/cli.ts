import { Command } from "commander";
import { createDaemonCommand } from "./commands/daemon/index.js";
import { startCommand as daemonStartCommand } from "./commands/daemon/start.js";
import { daemonStatusCommand } from "./commands/daemon/status.js";
import { daemonRestartCommand } from "./commands/daemon/restart.js";
import { cliIdentity, type CliIdentity } from "@hoorse/server/daemon-control";
import { addDaemonHomeOption, setProgramIdentity } from "./utils/command-options.js";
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

/**
 * The CLI as the binary it runs from: `cliIdentity` reads it from the executable. An in-process
 * test passes the identity it plays. Every command reads the identity from here
 * (`commandIdentity`), never from the process.
 */
export function createCli(options: { identity?: CliIdentity } = {}): Command {
  const identity = options.identity ?? cliIdentity();
  const program = new Command();

  program
    .name(identity.name)
    .description("Hoorse CLI - manage the daemon")
    .version(VERSION, "-v, --version", "output the version number")
    // Global output options
    .option("-o, --format <format>", "output format: table, json", "table")
    .option("--json", "output in JSON format (alias for --format json)")
    .option("--no-color", "disable colored output");
  addDaemonHomeOption(program);

  // Top-level local daemon shortcuts
  program.addCommand(daemonStartCommand());

  program.addCommand(daemonStatusCommand());
  program.addCommand(daemonRestartCommand());

  // Daemon commands
  program.addCommand(createDaemonCommand());

  // Stop root parsing at the command. Keep global options available after a command.
  program.enablePositionalOptions();
  for (const command of program.commands) {
    for (const option of program.options) {
      if (option.long === "--version") continue;
      if (!command.options.some((local) => local.long === option.long)) command.addOption(option);
      if (option.long === "--home") continue;
      command.on(`option:${option.name()}`, () => {
        const key = option.attributeName();
        program.setOptionValueWithSource(key, command.opts()[key], "cli");
      });
    }
    command.version(VERSION, "-v, --version", "output the version number");
  }

  const enforceSelectorDuplicates = (command: Command) => {
    for (const option of command.options) {
      if (option.long !== "--home") continue;
      option.argParser((value: string, previous: string | undefined) => {
        if (previous !== undefined && previous !== value)
          throw {
            code: "TARGET_AMBIGUOUS",
            message: `Conflicting duplicate ${option.long} selectors.`,
          };
        return value;
      });
    }
    command.commands.forEach(enforceSelectorDuplicates);
  };
  enforceSelectorDuplicates(program);
  setProgramIdentity(program, identity);
  if (identity.channel === "beta") guardBeta(program, identity);
  return program;
}
