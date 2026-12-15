// The host settings feature: Settings › Host pages (Projects, Models, MCP servers, Devices) and the device
// Logs page, filled into the settings frame's default pages. A host's status and daemon live on its Saved hosts page. `registerHostSettingsFeature()`
// registers them; the integrator calls it once at startup, after `registerSettingsFeature()`.
import { fillSettingsPage } from "../settings";
import { DevicesPage } from "./devices";
import { LogsPage } from "./logs";
import { McpPage } from "./mcp";
import { ModelsPage } from "./models";
import { ProjectsPage } from "./projects";

export { DevicesPage } from "./devices";
export { ModelsPage } from "./models";
export { ProjectsPage } from "./projects";
export { McpPage } from "./mcp";
export { LogsPage } from "./logs";
export { OpenCodeServiceSection } from "./opencode-section";
export { SettingsWriteScope, useSettingsWritesAllowed } from "./shared";

let removers: (() => void)[] | null = null;

/** Fills the Host pages (Projects, Models, MCP servers, Devices) and the Logs page. Returns a remover. */
export function registerHostSettingsFeature(): () => void {
  if (removers) return uninstallHostSettings;
  removers = [
    fillSettingsPage("projects", "host", ({ hostId }) => <ProjectsPage hostId={hostId} />),
    fillSettingsPage("models", "host", ({ hostId }) => <ModelsPage hostId={hostId} />),
    fillSettingsPage("mcp", "host", ({ hostId }) => <McpPage hostId={hostId} />),
    fillSettingsPage("devices", "host", ({ hostId }) => <DevicesPage hostId={hostId} />),
    fillSettingsPage("logs", "device", () => <LogsPage />),
  ];
  return uninstallHostSettings;
}

export function uninstallHostSettings(): void {
  for (const remove of (removers ?? []).reverse()) remove();
  removers = null;
}
