// How often an offline host is asked again. The desktop app is NSH's Mac, Windows and Linux app,
// form-factor.ts `isDesktop`. The phones use the longer native ladder.
import type { DaemonClientConfig } from "../client/daemon-client";
import { isDesktop } from "../../app/platform/form-factor";

const DESKTOP_RETRY_MAX_MS = 60_000;
const OTHER_RETRY_MAX_MS = 300_000;

// The app can open or come back before the network does: a phone's Tailscale tunnel passed no
// replies for about 15 s after the phone woke. For this long after the app opens or a phone app
// comes back (as `Core.setAppState` reports them), a remote host that hasn't answered reads
// Connecting, not Offline (`HostConnection`'s connecting window). A dial running when the window
// expires still decides the status.
export const CONNECTING_AFTER_FOREGROUND_MS = 25_000;

/**
 * The same cap for the socket each host's client reopens after it drops, once the client's
 * two-minute reconnect ladder ends (`nextReconnectDelay` in daemon-client.ts): retries then settle
 * at up to a minute on the desktop and five minutes on a phone.
 */
export function getAppClientReconnect(desktop: boolean = isDesktop): NonNullable<DaemonClientConfig["reconnect"]> {
  return {
    prolongedOffline: {
      afterMs: 120_000,
      maxDelayMs: desktop ? DESKTOP_RETRY_MAX_MS : OTHER_RETRY_MAX_MS,
    },
  };
}
