// Which Hoorse this is: the release app or Hoorse Beta.
//
// The beta is packaged by scripts/beta-channel.mjs with a data folder of its own (BETA_DATA_DIR_NAME in
// place of Hoorse's), and the channel is read back from that folder's name, so the secrets a build keeps
// in the Keychain can't be namespaced differently from what it keeps in Storage. Anything that is not
// the beta's folder (Hoorse's, no folder at all as in headless tests, Android's app-private files) is
// `stable`. Android's beta is a separate app by its application id (`com.ragokan.hoorse.beta`): its
// storage and its secure store's files are already its own.
export type AppChannel = "stable" | "beta";

/** The beta's data folder on the desktop, the last part of the manifest's `dataDir`. */
export const BETA_DATA_DIR_NAME = "Hoorse Beta";
export const BETA_DAEMON_HOME_NAME = ".hoorse-beta";

/** The channel of an app whose `process.dataDir` is `dataDir`. */
export function channelOfDataDir(dataDir: string | null | undefined): AppChannel {
  if (!dataDir) return "stable";
  const name = dataDir.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  return name === BETA_DATA_DIR_NAME ? "beta" : "stable";
}

/** This run's channel. */
export const APP_CHANNEL: AppChannel = channelOfDataDir(process.dataDir);
