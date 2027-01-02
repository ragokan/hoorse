import { Command } from "commander";
import { cliIdentity } from "@hoorse/server/daemon-control";
import { selectDaemonTarget } from "./daemon-target.js";

export function withGlobalOptions<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => {
    const command = args.at(-1);
    if (!(command instanceof Command))
      throw new TypeError("A command action receives its Command last");
    const options = command.optsWithGlobals();
    // The program names its identity (cli.ts); a command run without one is the executable's.
    options.identity ??= cliIdentity();
    options.daemonTarget = selectDaemonTarget(options, process.env, options.identity);
    args.splice(args.length - 2, 1, options);
    return handler(...args);
  };
}
