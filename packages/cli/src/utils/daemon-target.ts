import { cliIdentity, resolveHoorseHome, type CliIdentity } from "@hoorse/server/daemon-control";

/**
 * The beta CLI is the release binary installed as `hoorse-beta` (UPDATE.md "Beta on studio"),
 * which `cliIdentity` reads from the executable. It defaults to the beta's home and ignores
 * HOORSE_HOME: agent shells and the production launchd agent export production's, and
 * `hoorse-beta daemon stop` must never reach it.
 */
const BETA_HOME = "~/.hoorse-beta";

/** The home this CLI's help gives as its default. */
export function defaultHome(identity: CliIdentity = cliIdentity()): string {
  return identity.channel === "beta" ? BETA_HOME : "~/.hoorse";
}

/** The home the environment selects, as this CLI reads it. */
export function environmentHome(
  env: Readonly<Record<string, string | undefined>>,
  identity: CliIdentity = cliIdentity(),
): string | undefined {
  return identity.channel === "beta" ? BETA_HOME : env.HOORSE_HOME;
}

/** The CLI manages only daemons on this machine: the one whose home it selects. */
export interface DaemonTarget {
  home: string;
}

export function selectDaemonTarget(
  options: { home?: string },
  processEnv: NodeJS.ProcessEnv = process.env,
  identity: CliIdentity = cliIdentity(),
): DaemonTarget {
  if (options.home !== undefined && !options.home.trim())
    throw { code: "TARGET_INVALID", message: "--home requires a non-empty value." };
  const home = options.home ?? environmentHome(processEnv, identity);
  return { home: resolveHoorseHome({ HOORSE_HOME: home }) };
}

export function describeDaemonTarget(target: DaemonTarget): string {
  return `home ${target.home}`;
}
