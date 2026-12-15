import type { JSX } from "nsh";
import type { Core } from "../core";
import type { BuiltInHost } from "../core/hosts/registry";
import type { DesktopProfile } from "../features/system/local-daemon/desktop-profile";
import type { InkPalette } from "../ui/tokens";
import type { TrustmeServer } from "./connect/types";
import type { GenuiBuild } from "./genui/contract";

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
  /** The Trustme server this build carries (scripts/channel.mjs fills it at packaging), or null when it names none. */
  readonly server: TrustmeServer | null;
  /** `server` as the one host core registers (id `trustme`), or null without a usable server. */
  readonly builtInHost: BuiltInHost | null;
  /** The welcome route's content: "Sign in to Trustme" (the web page says when the server can't be reached). */
  readonly signIn: () => JSX.Element;
  /** The Trustme daemon's address on its own host. */
  readonly daemonListen: string;
  readonly desktopProfile: DesktopProfile;
  /** The theme a new install starts in, mixed as Hoorse's presets are (ui/tokens.ts). */
  readonly ink: InkPalette;
  /** The web shell's startup hooks (the only platform where Trustme replaces pairing with /trustme/bootstrap.json). */
  readonly web: TrustmeWebShell;
  /** Registers Trustme's screens, slots and overlays (features/index.ts, at startup). */
  readonly registerFeatures?: (core: Core) => () => void;
  /** Registers Trustme's agents sidebar in the shell's sidebar slot (features/sidebar/register.ts). */
  readonly registerSidebar?: () => () => void;
  /** The agent's name for its main conversation (or any session in its folder when no main id is known yet). */
  readonly sessionTitle?: (hostId: string, directory: string | undefined, sessionId?: string) => string | null;
  /** Generative UI: the lazy renderer for render_spec/show_widget/edit_widget tool parts. */
  readonly genui: GenuiBuild;
}
