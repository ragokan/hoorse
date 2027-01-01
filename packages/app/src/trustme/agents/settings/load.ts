// Loads an agent's settings for a sheet: the daemon refuses with "No such agent" when the person lost access.
import { signal } from "nsh";
import type { HostStore } from "../../../core";
import { readAgentSettings } from "./rpc";
import type { AgentSettingsView } from "@hoorse/protocol/trustme/views";

export function loadSettings(host: HostStore, directory: string) {
  const settings = signal<AgentSettingsView | null>(null);
  const error = signal<string | null>(null);
  let alive = true;
  const load = async () => {
    error.set(null);
    try {
      const next = await readAgentSettings(host.api, directory);
      if (alive) settings.set(next);
    } catch (failure) {
      if (alive) error.set(failure instanceof Error && failure.message ? failure.message : "Could not load the helper's settings.");
    }
  };
  void load();
  return { settings, error, reload: load, dispose: () => void (alive = false) };
}