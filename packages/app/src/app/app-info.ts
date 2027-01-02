// The app as it was built (NSH `appInfo()`): nsh.json's version and build, or the ones `nsh package`
// / `nsh publish` were given.
import { appInfo } from "nsh";

/** The app's version (nsh.json `version`), the release a daemon must run too; null when nothing gives one. */
export function appVersion(): string | null {
  return appInfo().version;
}
