// The header's Settings button opens the agent's settings (track B: openAgentSettings). Until that lands, the button
// has nothing to open; the header keeps the call so the wiring is one import away.
import type { HostStore } from "../../core";

export function openAgentSettings(host: HostStore, directory: string): void {
  void host;
  void directory;
}
