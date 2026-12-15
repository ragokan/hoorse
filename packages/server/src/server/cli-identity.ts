import path from "node:path";

/** The beta installs the release binary as `hoorse-beta`, a file of its own (UPDATE.md). */
const BETA_CLI_NAME = "hoorse-beta";

/** The CLI build a process runs as: the name its advice gives and the channel it runs. */
export interface CliIdentity {
  name: string;
  channel: "stable" | "beta";
}

/**
 * The identity of the binary `executable` names. The CLI and the daemon it starts run from one
 * binary, as does a daemon the desktop app starts with the binary it bundles, so each reads the
 * same identity from its own executable. Anything else,
 * including a run from source under Bun, is the stable `hoorse`.
 */
export function cliIdentity(executable: string = process.execPath): CliIdentity {
  return path.basename(executable) === BETA_CLI_NAME
    ? { name: BETA_CLI_NAME, channel: "beta" }
    : { name: "hoorse", channel: "stable" };
}
