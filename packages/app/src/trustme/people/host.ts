// Which host Trustme reads: the app's one server, the built-in host (src/trustme/connect), once the person has signed in. The web page's
// adopted host has an id of its own, and a test Core a fixture host: those fall back to the first connected host, else the first saved.
import type { Core, HostStore } from "../../core";
import { TRUSTME_HOST_ID } from "../connect/host";

export function trustmeHost(core: Core): HostStore | undefined {
  const hosts = core.hosts();
  return hosts.find((host) => host.id === TRUSTME_HOST_ID) ?? hosts.find((host) => host.connected()) ?? hosts[0];
}
