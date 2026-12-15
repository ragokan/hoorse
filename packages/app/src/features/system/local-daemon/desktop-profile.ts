import { trustme } from "#trustme";
import { APP_CHANNEL, BETA_DAEMON_HOME_NAME, type AppChannel } from "../../../core/native/app-channel";

/** Which installation this build is. Production is `stable`. */
export type DesktopChannel = AppChannel;

export interface DesktopProfile {
  channel: DesktopChannel;
  /** Menu bar, Dock, userData and log folder name. */
  appName: string;
  /** The URL scheme the bundle claims for session links. */
  urlScheme: string;
  /** Added to this Mac's name in hello, so Devices tells the apps apart. */
  machineSuffix: string | null;
  daemon: {
    /** The daemon home, relative to the user's home directory. */
    homeName: string;
    /** Whether HOORSE_HOME from the login shell may move the home. */
    honorsHomeEnvironment: boolean;
    binaryName: string;
    /** The installed launchd agent whose daemon reads as "started by the system service". */
    launchdLabel: string | null;
    /** Default for "Run the local daemon while Hoorse is open". */
    runWhileOpen: boolean;
  };
}

export const STABLE_PROFILE: DesktopProfile = {
  channel: "stable",
  appName: "Hoorse",
  urlScheme: "hoorse",
  machineSuffix: null,
  daemon: {
    homeName: ".hoorse",
    honorsHomeEnvironment: true,
    binaryName: "hoorse",
    launchdLabel: "com.ragokan.hoorse.daemon",
    runWhileOpen: false,
  },
};

/**
 * The beta shares OpenCode, its sessions, logins and config with production, and nothing that
 * identifies production's daemon or app: its own home, CLI, port, userData and URL scheme. It
 * ignores HOORSE_HOME because agent shells and launchd plists export production's home.
 */
export const BETA_PROFILE: DesktopProfile = {
  channel: "beta",
  appName: "Hoorse Beta",
  urlScheme: "hoorse-beta",
  machineSuffix: "Beta",
  daemon: {
    homeName: BETA_DAEMON_HOME_NAME,
    honorsHomeEnvironment: false,
    binaryName: "hoorse-beta",
    launchdLabel: "com.ragokan.hoorse.daemon.beta",
    runWhileOpen: true,
  },
};

/** Trustme's profile is in src/trustme/ (its build only). */
export const DESKTOP_PROFILE = trustme?.desktopProfile ?? (APP_CHANNEL === "beta" ? BETA_PROFILE : STABLE_PROFILE);
