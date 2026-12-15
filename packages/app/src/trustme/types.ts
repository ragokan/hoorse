import type { Core } from "../core";
import type { DesktopProfile } from "../features/system/local-daemon/desktop-profile";
import type { InkPalette } from "../ui/tokens";

/** Trustme's browser shell (src/trustme/web/): the page is served by the Trustme daemon behind Access. */
export interface TrustmeWebShell {
  /** Runs at startup in a browser only: hands encrypted routes the pure-JS primitives. */
  installE2ee(): Promise<void>;
  /** Runs at startup in a browser only: saves /trustme/bootstrap.json as the host, before the first frame. */
  adopt(core: Core): Promise<void>;
}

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
  /** The web shell's startup hooks (the only platform where Trustme replaces pairing with /trustme/bootstrap.json). */
  readonly web: TrustmeWebShell;
}