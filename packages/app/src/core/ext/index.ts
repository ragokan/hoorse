// The data layer's extensions for the Settings, Hosts and other screens. Each store is shared per
// HostStore (`hostConfig(host)`, `hostMcp(host)`…) and
// lives outside components: a screen retains what it shows (`retainWhileMounted(store)`) and reads
// the tracked accessors. Fixtures: `withExtFixtures(core)` from "./fixtures".
export * from "./resource";
export * from "./settings-resource";
export * from "./store-signal";
export * from "./daemon";
export * from "./config";
export * from "./format";

// Settings → Models
export * from "./settings-catalog";
// build/plan are modes, not Agents (the model picker's Agents search).
export * from "./settings/agent-modes";

// Settings → MCP servers
export * from "./mcp/store";
export * from "./mcp/connection-failure";
export * from "./mcp/actions";
export * from "./mcp/state";
export { parseFolderPolicy, type FolderPolicy } from "./mcp/folder-policy";

// Settings → Usage, Claude pool
export * from "./usage/store";
export * from "./usage/averages";
export * from "./usage/preferences";
export * from "./usage/format";
export * from "./usage/claude-pool";
export {
  openDesignUsage,
  OpenDesignSource,
  openDesignPinnedWindowId,
  openDesignWindowId,
  pinnedOpenDesignWindow,
  type OpenDesignUsage,
  type OpenDesignWindowId,
} from "./usage/opendesign";
export {
  openCodeUsage,
  OpenCodeSource,
  openCodeMeterUsed,
  openCodePinnedWindowId,
  openCodeShownPercent,
  openCodeWindowLabel,
  parseOpenCodeUsage,
  pinnedOpenCodeWindow,
  type OpenCodeGoUsage,
  type OpenCodeMeter,
  type OpenCodeUsage,
  type OpenCodeWindowId,
} from "./usage/opencode";

// Automations
export * from "./automations/store";
export type { AutomationInfo } from "@opencode/client";
export * from "./automations/format";

// Machine
export * from "./machine/store";
export * from "./machine/machines";
export * from "./machine/format";
export * from "./machine/icon-cache";

// Settings → Logs
export * from "./logs/store";
export {
  clearTargets,
  describeOccurrences,
  describeRetention,
  filterEntries,
  formatGroupsAsText,
  hostProblemGroup,
  sourceShowsHost,
  type ClearTarget,
  type HostLogsListing as ProblemLogsListing,
  type LevelFilter,
  type ProblemGroup,
  type SourceFilter,
} from "./logs/model";

// Settings → Host (daemon, OpenCode service)
export * from "./host-overview";
export * from "./settings/version";
export * from "./settings/daemon-lifecycle";

// Settings → Projects
export * from "./projects/store";
export * from "./projects/editor-model";
