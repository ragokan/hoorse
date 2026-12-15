import { admitsBeyondDefaults, hostnameEntryProblem } from "./host-allowlist.js";
import {
  formatListenTarget,
  isLocalOnlyListen,
  listenProblem,
  parseListenString,
} from "./listen-address.js";

// What a daemon refuses to start with (docs/security.md#network-and-admission). The daemon runs
// these at start, and the desktop runs them on config.json before it starts one, so Settings shows
// the daemon's own reason instead of an exit code.

/** The settings the checks read, as the daemon resolves them. */
export interface DaemonStartSettings {
  listen?: string;
  hostnames?: true | readonly string[];
  encryptedHostnames?: readonly string[];
  allowNetworkWithoutPassword?: boolean;
  hasPassword: boolean;
}

/** Who reads the reason: the CLI its advice names and the home whose config.json it names. */
export interface StartCheckReader {
  cli: string;
  hoorseHome: string;
}

const ENTRY_RULE =
  "Write each entry as a DNS name or an IP address, with a leading dot to take in its subdomains: no scheme, port, path, * or brackets, and an internationalised name in punycode (xn--…).";

/** Why a setting can't be loaded as written, or null. */
export function daemonSettingsProblem(
  settings: Omit<DaemonStartSettings, "hasPassword">,
): string | null {
  for (const [name, entries] of [
    ["daemon.encryptedHostnames", settings.encryptedHostnames],
    ["daemon.hostnames", settings.hostnames],
  ] as const) {
    if (entries === undefined || entries === true) continue;
    const bad = entries.filter((entry) => hostnameEntryProblem(entry) !== null);
    if (bad.length > 0) return `Refusing ${name} entries ${bad.join(", ")}. ${ENTRY_RULE}`;
  }
  if (settings.listen !== undefined && listenProblem(settings.listen) !== null)
    return `Refusing daemon.listen ${settings.listen}: write a socket path, <port>, auto:<port> or <host>:<port>, with a DNS name or an IP address as the host and a port up to 65535.`;
  return null;
}

/** Why a daemon with these settings refuses to start, or null when it starts. */
export function daemonStartProblem(
  settings: DaemonStartSettings,
  reader: StartCheckReader,
): string | null {
  const invalid = daemonSettingsProblem(settings);
  if (invalid) return invalid;
  if (settings.hasPassword) return null;
  const fix = `Set one with \`${reader.cli} daemon set-password --home ${reader.hoorseHome}\``;
  const tunnel = (settings.encryptedHostnames ?? []).map((name) => name.trim());
  // The opt-in doesn't cover a tunnel: it exists for a trusted network, not the internet.
  if (tunnel.length > 0)
    return `Refusing daemon.encryptedHostnames with no daemon password: anyone who reaches the tunnel for ${tunnel.join(", ")} would control the daemon, and daemon.allowNetworkWithoutPassword doesn't cover them. ${fix}, or remove them from daemon.encryptedHostnames in ${configPath(reader)}.`;
  if (settings.allowNetworkWithoutPassword === true) return null;
  const target = settings.listen === undefined ? null : parseListenString(settings.listen);
  if (target && !isLocalOnlyListen(target))
    return `Refusing to listen on ${formatListenTarget(target)} with no daemon password: anyone who can reach it would control the daemon. ${fix}, or set daemon.allowNetworkWithoutPassword to true in ${configPath(reader)}.`;
  return daemonHostnamesProblem(settings, reader);
}

/**
 * Why a daemon with no password refuses these `daemon.hostnames`, or null. A tunnel or proxy that
 * serves a loopback daemon under a name it accepts brings in whoever reaches the proxy, as a
 * network listener would, so the opt-in accepts both. A reload checks this alone: the password and
 * the opt-in change only on restart.
 */
export function daemonHostnamesProblem(
  settings: DaemonStartSettings,
  reader: StartCheckReader,
): string | null {
  if (settings.hasPassword || settings.allowNetworkWithoutPassword === true) return null;
  const names =
    settings.hostnames === true
      ? "true, which accepts any Host,"
      : (settings.hostnames ?? [])
          .map((name) => name.trim())
          .filter(admitsBeyondDefaults)
          .join(", ");
  if (names === "") return null;
  return `Refusing daemon.hostnames ${names} with no daemon password: a tunnel or proxy serving them would make anyone who reaches it the daemon's owner. Set one with \`${reader.cli} daemon set-password --home ${reader.hoorseHome}\`, or set daemon.allowNetworkWithoutPassword to true in ${configPath(reader)}, which makes anyone who reaches the proxy the owner unless the proxy authenticates them.`;
}

function configPath({ hoorseHome }: StartCheckReader): string {
  return `${hoorseHome.replace(/[\\/]+$/, "")}/config.json`;
}
