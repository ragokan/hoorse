import type { DesktopProfile } from "../features/system/local-daemon/desktop-profile";
import type { InkPalette } from "../ui/tokens";

/** What a Trustme build adds to the shared code (index.ts); Hoorse's and the beta's builds get null (off.ts). */
export interface TrustmeBuild {
  /** A string only index.ts holds: scripts/check-release-bundle.mjs looks for it in bundles. */
  readonly marker: string;
  /** The URL scheme the app claims (scripts/channel.mjs trustme), for its session links. */
  readonly scheme: string;
  /** The Trustme daemon's address on its own host. */
  readonly daemonListen: string;
  readonly desktopProfile: DesktopProfile;
  /** The theme a new install starts in, mixed as Hoorse's presets are (ui/tokens.ts). */
  readonly ink: InkPalette;
}