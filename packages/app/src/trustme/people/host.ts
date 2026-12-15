// Which host Trustme reads: one household daemon, but the Core keeps local and saved hosts.
import type { Core, HostStore } from "../../core";

/** The first connected host in the Core's order, else the first saved one (reactive). */
export function trustmeHost(core: Core): HostStore | undefined {
  const hosts = core.hosts();
  return hosts.find((host) => host.connected()) ?? hosts[0];
}
