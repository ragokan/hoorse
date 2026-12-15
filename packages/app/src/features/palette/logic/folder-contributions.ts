// Each row's title and icon come from the action catalog (`DEFAULT_ACTIONS`). The keyboard
// dispatcher's action definitions are shell action ids here (`runAction`); tab navigation is the split
// `folder.tab.navigate.previous` / `.next`.
import { DEFAULT_ACTIONS } from "../../../app";
import type { CommandCenterContribution, CommandCenterIcon, ShortcutKey } from "./contributions";

const SECTION = "Session actions";

/** What the palette dispatches: a shell action id (folder.tab.copy-id and friends are handled locally). */
export interface FolderActionDefinition {
  id: string;
  scope: "folder" | "sidebar";
}

export interface FolderCommandCenterSource {
  sessionActive: boolean;
  /** The action's shortcut, absent when it has none. */
  shortcutKeys(id: string): ShortcutKey[][] | undefined;
  icon(id: string): CommandCenterIcon | undefined;
  capabilities: {
    /**
     * Absent when the focused tab has no agent that can host a side chat. A side chat forks the agent's
     * conversation, so it needs the first response; before that the entry is listed disabled with the
     * reason rather than hidden.
     */
    sideChat?: { status: "available" } | { status: "disabled"; reason: string };
  };
  activeTabKind: "file" | "session" | "side-chat" | "files" | null;
  /** Null on a non-git folder, or before the folder's VCS answers. Omits Copy branch name. */
  currentBranch: string | null;
  dispatch(action: FolderActionDefinition): void;
  copyPath(): void;
  copyBranchName(): void;
}

interface FolderActionPresentation {
  /** The catalog entry (a shell action id) that names the row and gives its icon. */
  actionId: string;
  /** Replaces the catalog title. */
  title?: string;
  /** Shows the action's shortcut on the row. */
  shortcut?: boolean;
}

function presentation(source: FolderCommandCenterSource, input: FolderActionPresentation) {
  return {
    kind: "action" as const,
    title: input.title ?? DEFAULT_ACTIONS[input.actionId]?.title ?? input.actionId,
    sectionTitle: SECTION,
    icon: source.icon(input.actionId),
    shortcutKeys: input.shortcut ? source.shortcutKeys(input.actionId) : undefined,
  };
}

function buildFolderAction(
  input: FolderActionPresentation & {
    source: FolderCommandCenterSource;
    id: string;
    rank: number;
    keywords: readonly string[];
    action: FolderActionDefinition;
    visibility: "always" | "query";
    /** Lists the action but makes selecting it a no-op; shown as the row's subtitle. */
    disabledReason?: string;
  },
): CommandCenterContribution {
  return {
    id: input.id,
    group: "folder",
    groupRank: -1,
    rank: input.rank,
    keywords: input.keywords,
    visibility: input.visibility,
    disabled: input.disabledReason !== undefined ? true : undefined,
    run: () => input.source.dispatch(input.action),
    presentation: { ...presentation(input.source, input), subtitle: input.disabledReason },
  };
}

type QueryActionInput = Omit<Parameters<typeof buildFolderAction>[0], "source" | "visibility" | "disabledReason">;

function buildQueryAction(source: FolderCommandCenterSource, input: QueryActionInput): CommandCenterContribution {
  return buildFolderAction({ ...input, source, visibility: "query" });
}

function buildPanelContributions(source: FolderCommandCenterSource): CommandCenterContribution[] {
  return [
    buildQueryAction(source, {
      id: "tab:open:files",
      rank: 5,
      actionId: "folder.tab.target.files",
      title: `Open ${DEFAULT_ACTIONS["folder.tab.target.files"]?.title ?? "Files"}`,
      keywords: ["open", "files", "tab", "side", "panel"],
      action: { id: "folder.tab.target.files", scope: "folder" },
    }),
  ];
}

function buildActiveTabContributions(source: FolderCommandCenterSource): CommandCenterContribution[] {
  const contributions: CommandCenterContribution[] = [
    buildQueryAction(source, {
      id: "tab:previous",
      rank: 30,
      actionId: "folder.tab.navigate.previous",
      shortcut: true,
      keywords: ["tab", "previous", "switch", "navigate"],
      action: { id: "folder.tab.navigate.previous", scope: "folder" },
    }),
    buildQueryAction(source, {
      id: "tab:next",
      rank: 31,
      actionId: "folder.tab.navigate.next",
      shortcut: true,
      keywords: ["tab", "next", "switch", "navigate"],
      action: { id: "folder.tab.navigate.next", scope: "folder" },
    }),
    buildQueryAction(source, {
      id: "tab:close-current",
      rank: 32,
      actionId: "folder.tab.close.current",
      shortcut: true,
      keywords: ["tab", "close", "current", "panel"],
      action: { id: "folder.tab.close.current", scope: "folder" },
    }),
  ];
  if (source.activeTabKind === "session" || source.activeTabKind === "side-chat") {
    contributions.push(
      buildQueryAction(source, {
        id: "tab:copy-id",
        rank: 34,
        actionId: "session.copy-id",
        keywords: ["tab", "copy", "id"],
        action: { id: "folder.tab.copy-id", scope: "folder" },
      }),
    );
  }
  if (source.activeTabKind === "session") {
    contributions.push(
      buildQueryAction(source, {
        id: "tab:reload-current",
        rank: 35,
        actionId: "session.reload",
        keywords: ["tab", "session", "reload"],
        action: { id: "folder.tab.reload-current", scope: "folder" },
      }),
    );
  }
  if (source.activeTabKind === "file") {
    contributions.push(
      buildQueryAction(source, {
        id: "tab:copy-file-path",
        rank: 37,
        actionId: "file.copy-path",
        keywords: ["tab", "file", "copy", "path"],
        action: { id: "folder.tab.copy-file-path", scope: "folder" },
      }),
    );
  }
  return contributions;
}

function buildFolderCallback(
  input: FolderActionPresentation & {
    source: FolderCommandCenterSource;
    id: string;
    rank: number;
    keywords: readonly string[];
    run: () => void;
  },
): CommandCenterContribution {
  return {
    id: input.id,
    group: "folder",
    groupRank: -1,
    rank: input.rank,
    keywords: input.keywords,
    visibility: "query",
    run: input.run,
    presentation: presentation(input.source, input),
  };
}

function buildCreationContributions(source: FolderCommandCenterSource): CommandCenterContribution[] {
  const contributions: CommandCenterContribution[] = [];
  if (source.capabilities.sideChat)
    contributions.push(
      buildFolderAction({
        source,
        id: "session:side-chat",
        rank: 0.5,
        actionId: "session.side-chat",
        keywords: ["side", "chat", "fork", "btw"],
        action: { id: "session.side-chat", scope: "folder" },
        visibility: "always",
        disabledReason: source.capabilities.sideChat.status === "disabled" ? source.capabilities.sideChat.reason : undefined,
      }),
    );
  return contributions;
}

export function buildFolderCommandCenterContributions(source: FolderCommandCenterSource): CommandCenterContribution[] {
  const contributions = [
    ...buildCreationContributions(source),
    ...buildPanelContributions(source),
    ...buildActiveTabContributions(source),
  ];

  if (source.sessionActive)
    contributions.push(
      buildQueryAction(source, {
        id: "session:rename",
        rank: 21,
        actionId: "session.rename",
        shortcut: true,
        keywords: ["rename", "title", "name", "label"],
        action: { id: "session.rename", scope: "folder" },
      }),
      buildQueryAction(source, {
        id: "session:archive",
        rank: 20,
        actionId: "session.archive",
        shortcut: true,
        keywords: ["archive", "hide", "session"],
        action: { id: "session.archive", scope: "folder" },
      }),
    );
  contributions.push(
    buildFolderCallback({
      source,
      id: "folder:copy-path",
      rank: 22,
      actionId: "folder.copy-path",
      keywords: ["copy", "path", "directory", "folder", "cwd"],
      run: source.copyPath,
    }),
  );

  // Omitted rather than present-and-failing: a non-git folder has nothing to copy.
  if (source.currentBranch) {
    contributions.push(
      buildFolderCallback({
        source,
        id: "folder:copy-branch-name",
        rank: 23,
        actionId: "folder.copy-branch-name",
        keywords: ["copy", "branch", "git", source.currentBranch],
        run: source.copyBranchName,
      }),
    );
  }

  // Toggle side panel and Toggle focus mode belong here, NOT in the root set: their handlers live on the
  // folder screen, so a global registration would list two entries that silently no-op on Settings,
  // History, Automations and Home. Toggle left sidebar is global and stays in the root set; that is why
  // the three toggles render in two non-adjacent sections.
  contributions.push(
    buildQueryAction(source, {
      id: "folder:toggle-explorer-sidebar",
      rank: 25,
      actionId: "sidebar.toggle.right",
      shortcut: true,
      keywords: ["toggle", "side", "panel", "sidebar", "explorer", "files"],
      action: { id: "sidebar.toggle.right", scope: "sidebar" },
    }),
    buildQueryAction(source, {
      id: "folder:toggle-focus-mode",
      rank: 26,
      actionId: "folder.focus.toggle",
      shortcut: true,
      keywords: ["toggle", "focus", "zen", "distraction", "fullscreen"],
      action: { id: "folder.focus.toggle", scope: "folder" },
    }),
  );

  return contributions;
}