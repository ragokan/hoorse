import { join, resolve } from "path";
import type { DesktopProfile } from "./desktop-profile";

/** An environment as Node's `process.env` holds it. */
export type ProcessEnv = Record<string, string | undefined>;

/** The daemon home, CLI and launchd agent this app manages. */
export interface LocalDaemonIdentity {
  home: string;
  binaryName: string;
  launchdLabel: string | null;
}

function expandHome(input: string, homedir: string): string {
  if (input === "~") return homedir;
  if (input.startsWith("~/")) return join(homedir, input.slice(2));
  return input;
}

/**
 * Production takes the home the CLI would pick: HOORSE_HOME from the login shell, else ~/.hoorse.
 * The beta always uses its own home: a login shell, agent shell or launchd plist that exports
 * HOORSE_HOME names production's.
 */
export function resolveLocalDaemonIdentity(input: {
  profile: DesktopProfile;
  env: ProcessEnv;
  homedir: string;
}): LocalDaemonIdentity {
  const { daemon } = input.profile;
  const configured = daemon.honorsHomeEnvironment ? input.env.HOORSE_HOME?.trim() : undefined;
  return {
    // A relative home resolves against /, the working directory of an app the Finder or the Dock opens.
    home: resolve("/", expandHome(configured || `~/${daemon.homeName}`, input.homedir)),
    binaryName: daemon.binaryName,
    launchdLabel: daemon.launchdLabel,
  };
}

/**
 * The environment for the CLI that starts and stops the daemon. The app always passes --home;
 * the beta also drops the home and identity override a shell carries for production, so
 * only that explicit home can point its CLI at a daemon.
 */
export function localDaemonCliEnv(profile: DesktopProfile, env: ProcessEnv): ProcessEnv {
  if (profile.daemon.honorsHomeEnvironment) return env;
  const { HOORSE_HOME: _home, HOORSE_SERVER_ID: _serverId, ...rest } = env;
  return rest;
}
