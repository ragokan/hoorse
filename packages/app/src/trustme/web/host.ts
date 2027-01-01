// The web shell's saved host: the daemon that served the shell, reached same-origin at /ws/e2ee with
// the key and serverId /trustme/bootstrap.json carries. No pairing form, no password: the tunnel and
// the daemon recognize the signed-in person from the Access JWT on the upgrade.
import { UrlScheme } from "nsh";
import type { Core } from "../../core";
import type { WebBootstrap } from "@hoorse/protocol/trustme/views";
import { fetchBootstrap, type FetchBootstrapOptions } from "./bootstrap";

/** The saved host's label on this device (the app's name; the daemon's hostname stays its own). */
export const WEB_HOST_LABEL = "Trustme";

/**
 * The page's own origin as the daemon's WebSocket address: https -> wss, http -> ws, path /ws
 * (the encrypted route dials /ws/e2ee). Throws when the page has no http(s) address.
 */
export function hostUrlForPage(pageUrl: string | null | undefined): string {
  if (!pageUrl) throw new Error("The web shell has no page address.");
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    throw new Error("The web shell's page address is not a URL.");
  }
  if (page.protocol !== "https:" && page.protocol !== "http:") {
    throw new Error("The web shell was not served over http(s).");
  }
  return `${page.protocol === "https:" ? "wss:" : "ws:"}//${page.host}/ws`;
}

export interface AdoptBootstrapOptions extends FetchBootstrapOptions {
  /** Defaults to UrlScheme.url() (the page the shell runs on). */
  pageUrl?: string | null;
  /** An already-read bootstrap (tests, one fetch for several uses). */
  bootstrap?: WebBootstrap;
}

/**
 * Reads /trustme/bootstrap.json and saves (or refreshes) the daemon as this device's encrypted
 * primary host. Core connects it as the registry emits the change. Returns the bootstrap.
 */
export async function adoptBootstrap(core: Core, options: AdoptBootstrapOptions = {}): Promise<WebBootstrap> {
  const bootstrap = options.bootstrap ?? (await fetchBootstrap(options));
  const pageUrl = options.pageUrl !== undefined ? options.pageUrl : UrlScheme.url();
  const url = hostUrlForPage(pageUrl);
  const { entry } = await core.registry.upsertHost(
    {
      serverId: bootstrap.serverId,
      url,
      e2eePublicKey: bootstrap.e2eePublicKey,
      label: WEB_HOST_LABEL,
    },
    { moveSavedHost: true },
  );
  // Who is signed in is known before the first frame: what this browser kept for anyone else goes before it shows.
  core.host(entry.id)?.setPerson(bootstrap.me.id);
  return bootstrap;
}
