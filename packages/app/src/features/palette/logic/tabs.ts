// Tab cycling is a keymap binding, so it needs no guard of its own.
const COMMAND_CENTER_TABS = ["all", "workspaces", "files", "actions"] as const;
export type CommandCenterTab = (typeof COMMAND_CENTER_TABS)[number];

export const COMMAND_CENTER_TAB_LABELS: Record<CommandCenterTab, string> = {
  all: "All",
  workspaces: "Workspaces",
  files: "Files",
  actions: "Actions",
};

export function availableCommandCenterTabs(hasFolder: boolean): readonly CommandCenterTab[] {
  return hasFolder ? COMMAND_CENTER_TABS : COMMAND_CENTER_TABS.filter((tab) => tab !== "files");
}

export function commandCenterPlaceholder(tab: CommandCenterTab): string {
  if (tab === "files") return "Search files...";
  if (tab === "workspaces") return "Search folders and sessions...";
  if (tab === "actions") return "Search actions...";
  return "Search commands, files, folders, and sessions...";
}

export function cycleCommandCenterTab(
  tab: CommandCenterTab,
  backwards: boolean,
  tabs: readonly CommandCenterTab[] = COMMAND_CENTER_TABS,
): CommandCenterTab {
  const index = tabs.indexOf(tab);
  const delta = backwards ? -1 : 1;
  return tabs[(index + delta + tabs.length) % tabs.length]!;
}
