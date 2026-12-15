// The app as it was built (NSH `appInfo()`): nsh.json's version and build, or the ones `nsh package`
// / `nsh publish` were given.
import { appInfo } from "nsh";

/** The oldest daemon this app accepts (core/version.ts, where hosts/connection.ts reads it too); see there. */
export { MIN_DAEMON_VERSION } from "../core/version";

/**
 * The app's version (nsh.json `version`); null when nothing gives one.
 * Note: Hoorse nsh versions on its own (nsh.json), so a host's daemon version is not
 * expected to equal it.
 */
export function appVersion(): string | null {
  return appInfo().version;
}

/** The build number (nsh.json `build`); null when nothing gives one. */
export function appBuild(): number | null {
  return appInfo().build;
}

/** A development build (`nsh run`, `nsh dev`, `nsh test`, `nsh build` without `--release`). */
export function isDevelopmentBuild(): boolean {
  return appInfo().development;
}