import { Command, type Option } from "commander";
import { cliIdentity, type CliIdentity } from "@hoorse/server/daemon-control";
import { defaultHome, selectDaemonTarget } from "./daemon-target.js";

const JSON_OPTION_DESCRIPTION = "Output in JSON format";
const programIdentities = new WeakMap<Command, CliIdentity>();
/** Help text that names the default home, by the identity whose default it names. */
const homeHelp = new WeakMap<Option, (identity: CliIdentity) => string>();

function addHomeOption(command: Command, help: (home: string) => string): void {
  command.option("--home <path>", help(defaultHome()));
  const option = command.options.at(-1)!;
  homeHelp.set(option, (identity) => help(defaultHome(identity)));
}

/**
 * Makes `identity` the one `program`'s commands run as, for target selection, checks, advice and
 * the help's default home. Unnamed, a program runs as its executable (`cliIdentity`); cli.ts
 * names it, and an in-process test names the identity it plays.
 */
export function setProgramIdentity(program: Command, identity: CliIdentity): void {
  programIdentities.set(program, identity);
  const visit = (command: Command) => {
    for (const option of command.options) {
      const help = homeHelp.get(option);
      if (help) option.description = help(identity);
    }
    command.commands.forEach(visit);
  };
  visit(program);
}

/** The identity of the program `command` belongs to. */
export function commandIdentity(command: Command): CliIdentity {
  let root = command;
  while (root.parent) root = root.parent;
  return programIdentities.get(root) ?? cliIdentity();
}

export function addLocalDaemonOptions<T extends Command>(command: T): T {
  addHomeOption(command, (home) => `Local daemon home (default: ${home})`);
  return command;
}

export function addJsonOption<T extends Command>(command: T): T {
  command.option("--json", JSON_OPTION_DESCRIPTION);
  return command;
}

export function addDaemonHomeOption<T extends Command>(command: T): T {
  if (!command.options.some((option) => option.long === "--home"))
    addHomeOption(command, (home) => `Select a local daemon home (default: ${home})`);
  return command;
}

export function addJsonAndDaemonHomeOptions<T extends Command>(command: T): T {
  return addDaemonHomeOption(addJsonOption(command));
}

export function withGlobalOptions<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => {
    const command = args.at(-1);
    if (!(command instanceof Command))
      throw new TypeError("A command action receives its Command last");
    const options = command.optsWithGlobals();
    const homes = new Set<string>();
    for (let current: Command | null = command; current; current = current.parent) {
      const value = current.opts().home;
      if (typeof value === "string") homes.add(value);
    }
    if (homes.size > 1)
      throw { code: "TARGET_AMBIGUOUS", message: "Conflicting duplicate --home selectors." };
    const identity = commandIdentity(command);
    options.identity = identity;
    options.daemonTarget = selectDaemonTarget(options, process.env, identity);
    args.splice(args.length - 2, 1, options);
    return handler(...args);
  };
}
