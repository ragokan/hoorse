// The default macOS shortcuts and the action
// catalog every surface names an action from (actions/catalog.ts ACTIONS: titles, menu titles, pending
// titles, icons, Help's sections, order and search words). Keystrokes are NSH keymap strings (`mod` =
// Command); a space separates the strokes of a chord ("escape escape"). Relative navigation and the
// composer's message-input payloads are split into one action id each so every row has its own title.
// Shortcuts can't be rebound: these are the keys.
import type { IconName } from "../ui";
import { isMacOS } from "../platform/form-factor";

export type ShortcutSectionId = "general" | "folders-sessions" | "tabs-panes" | "layout" | "agent-input";

/** The help dialog's sections, in order (SHORTCUT_HELP_SECTION_ORDER / _LABELS). */
export const SHORTCUT_SECTIONS: readonly { id: ShortcutSectionId; title: string }[] = [
  { id: "general", title: "General" },
  { id: "folders-sessions", title: "Folders & Sessions" },
  { id: "tabs-panes", title: "Side panel" },
  { id: "layout", title: "Layout" },
  { id: "agent-input", title: "Agent Input" },
];

/** Where the keyboard focus is, as features report it (`setFocusScope`). */
export type FocusScope = "message-input" | "editable" | "other";

/** The shortcut conditions that apply on macOS. */
export interface ShortcutCondition {
  /** false: not while the Command Center is open. */
  commandCenter?: false;
  /** The focus scopes it fires in (any when left out). */
  focusScope?: FocusScope | readonly FocusScope[];
  /** Only while a foreground command can move to the background (`session.background`). */
  backgroundCommand?: true;
}

export interface ActionDefaults {
  /** Help, Settings and Command Center (the catalog's `title`). */
  title: string;
  /** Help dialog section; none for actions Help does not list. Help lists a section's rows in this table's order. */
  section?: ShortcutSectionId;
  /** Default keystrokes; [] for an action without a key. */
  keys: readonly string[];
  condition?: ShortcutCondition;
  /** Fire on auto-repeat (default false). */
  repeat?: boolean;
  /** Help dialog note, shown under the row. */
  note?: string;
  /** More text that finds the action in shortcut Help's search; Help does not show it. */
  keywords?: readonly string[];
  /** The short label row menus use, where the row's owner already names the subject. */
  menuTitle?: string;
  /** Shown in place of the title while the action runs. */
  pendingTitle?: string;
  /** The menu's and Command Center's icon (the catalog's lucide icon). */
  icon?: IconName;
  /** Command Center draws a few icons heavier; menus use the icon's own stroke. */
  iconStrokeWidth?: number;
}

const NO_CC = { commandCenter: false } as const;

/** Every action, by action id, in the catalog's order. */
export const DEFAULT_ACTIONS: Readonly<Record<string, ActionDefaults>> = {
  // General
  "command-center.toggle": { title: "Toggle command center", section: "general", keys: ["mod+p"] },
  "command-center.files": { title: "Search files", section: "general", keys: [], condition: NO_CC },
  "shortcuts.dialog.toggle": {
    title: "Keyboard shortcuts",
    section: "general",
    keys: ["shift+/"],
    condition: { focusScope: "other" },
    note: "Available when focus is not in a text field.",
    icon: "keyboard",
    iconStrokeWidth: 2.2,
  },
  "settings.toggle": { title: "Settings", section: "general", keys: ["mod+,"], condition: NO_CC },
  "settings.close": {
    title: "Close settings",
    keys: ["escape"],
    condition: { commandCenter: false, focusScope: ["message-input", "other"] },
  },

  // Folders & Sessions
  "agent.new": { title: "Add project", section: "folders-sessions", keys: ["mod+o"] },
  "session.new": {
    title: "New session",
    section: "folders-sessions",
    keys: ["mod+n"],
    condition: NO_CC,
    icon: "plus",
    iconStrokeWidth: 2.4,
  },
  "session.navigate.index": {
    title: "Jump to session",
    section: "folders-sessions",
    keys: ["mod+1", "mod+2", "mod+3", "mod+4", "mod+5", "mod+6", "mod+7", "mod+8", "mod+9"],
    condition: NO_CC,
  },
  "session.navigate.previous": {
    title: "Previous session",
    section: "folders-sessions",
    keys: ["mod+["],
    condition: { commandCenter: false, focusScope: ["message-input", "other"] },
  },
  "session.navigate.next": {
    title: "Next session",
    section: "folders-sessions",
    keys: ["mod+]"],
    condition: { commandCenter: false, focusScope: ["message-input", "other"] },
  },
  "session.mark-done": {
    title: "Mark as done",
    pendingTitle: "Marking as done...",
    section: "folders-sessions",
    keys: ["mod+shift+d"],
    condition: NO_CC,
    icon: "circle-check",
  },
  "session.rename": {
    title: "Rename session",
    menuTitle: "Rename",
    section: "folders-sessions",
    keys: ["mod+shift+r"],
    condition: NO_CC,
    icon: "pencil",
  },
  "session.prompt-jump": {
    title: "Jump to earlier prompt",
    section: "folders-sessions",
    keys: ["mod+alt+g"],
    condition: NO_CC,
  },
  "session.archive": {
    title: "Archive session",
    menuTitle: "Archive",
    pendingTitle: "Archiving...",
    section: "folders-sessions",
    keys: ["mod+shift+a"],
    condition: NO_CC,
    icon: "archive",
  },
  "session.pin": {
    title: "Pin chat",
    menuTitle: "Pin",
    section: "folders-sessions",
    // Cmd+Ctrl+Shift+P on Mac, Ctrl+Shift+P elsewhere.
    keys: isMacOS ? ["mod+ctrl+shift+p"] : ["ctrl+shift+p"],
    condition: NO_CC,
    icon: "pin",
  },
  "history.select-all": {
    title: "Select all in History",
    section: "folders-sessions",
    keys: ["mod+a"],
    condition: { commandCenter: false, focusScope: "other" },
    keywords: ["Selects every session the History filters match, while the list has focus."],
  },

  // Agent Input
  // Enter is the composer's own key (not a registered shortcut): the Help and Shortcuts rows show it with its note.
  "message-input.send": {
    title: "Send message",
    section: "agent-input",
    keys: [],
    note: "While the agent runs, Enter steers it. Command/Ctrl+Enter queues. Alt/Option+Enter queues first. With an empty draft, Command/Ctrl+Enter steers the next queued prompt.",
  },
  "message-input.focus": { title: "Focus message input", section: "agent-input", keys: ["mod+e"], condition: NO_CC },
  "message-input.model-toggle": {
    title: "Toggle model picker",
    section: "agent-input",
    keys: ["mod+/"],
    condition: { commandCenter: false, focusScope: ["message-input", "editable", "other"] },
  },
  "message-input.effort-cycle": {
    title: "Cycle thinking effort",
    section: "agent-input",
    keys: ["mod+shift+/"],
    condition: { commandCenter: false, focusScope: "message-input" },
  },
  "message-input.mode-cycle": {
    title: "Cycle agent mode",
    section: "agent-input",
    keys: ["shift+tab"],
    condition: { commandCenter: false, focusScope: "message-input" },
  },
  "session.interrupt": {
    title: "Interrupt session",
    section: "agent-input",
    keys: ["escape escape"],
    condition: { commandCenter: false, focusScope: ["message-input", "other"] },
  },
  "session.background": {
    title: "Move blocking command to background",
    section: "agent-input",
    keys: ["mod+b"],
    condition: { commandCenter: false, focusScope: ["message-input", "other"], backgroundCommand: true },
    note: "Only while a foreground command has been running for three seconds.",
  },

  // Side panel (tabs-panes). Side chat has no shortcut and no Help row any more.
  "session.side-chat": { title: "Side chat", keys: [], icon: "square-pen" },
  "folder.tab.target.files": { title: "Files", section: "tabs-panes", keys: ["mod+shift+e"], condition: NO_CC, icon: "files" },
  "folder.tab.close.current": { title: "Close panel tab", section: "tabs-panes", keys: ["mod+w"], condition: NO_CC, icon: "x" },
  "folder.tab.navigate.previous": {
    title: "Previous tab",
    section: "tabs-panes",
    keys: ["mod+shift+[", "alt+shift+["],
    condition: NO_CC,
    icon: "arrow-left",
  },
  "folder.tab.navigate.next": {
    title: "Next tab",
    section: "tabs-panes",
    keys: ["mod+shift+]", "alt+shift+]"],
    condition: NO_CC,
    icon: "arrow-right",
  },

  // Layout
  "sidebar.toggle.left": { title: "Toggle left sidebar", section: "layout", keys: ["ctrl+b"], icon: "sidebar" },
  "sidebar.toggle.right": { title: "Toggle side panel", section: "layout", keys: ["mod+l", "ctrl+`"], condition: NO_CC, icon: "panel" },
  "sidebar.toggle.both": { title: "Toggle both sidebars", section: "layout", keys: ["mod+."], condition: NO_CC },
  "folder.focus.toggle": { title: "Toggle focus mode", section: "layout", keys: ["mod+shift+f"], condition: NO_CC, icon: "focus" },

  // Catalog actions without a shortcut: menus and the Command Center name them from here.
  "session.restore": { title: "Restore", pendingTitle: "Restoring...", keys: [], icon: "archive" },
  "session.mark-read": { title: "Mark as read", keys: [], icon: "circle-check" },
  "session.mark-unread": { title: "Mark as unread", keys: [], icon: "circle" },
  "session.unpin": { title: "Unpin chat", menuTitle: "Unpin", keys: [], icon: "pin-off" },
  "session.reload": { title: "Reload session", keys: [], icon: "rotate-cw" },
  "session.copy-id": { title: "Copy session ID", keys: [], icon: "copy" },
  "file.copy-path": { title: "Copy file path", keys: [], icon: "copy" },
  "folder.copy-path": { title: "Copy folder path", keys: [], icon: "copy" },
  "folder.copy-branch-name": { title: "Copy branch name", keys: [], icon: "copy" },

  // Application menu, not in the help dialog or the Command Center: window.bringAllToFront, and app.reload (Cmd+R, Ctrl on
  // Android and Windows: `mod` follows the platform, nsh.md keymap). Every focus scope, so it
  // fires in the composer too and is consumed there instead of typing "r".
  "window.bringAllToFront": { title: "Bring All to Front", keys: [] },
  "app.reload": {
    title: "Reload",
    keys: ["mod+r"],
    condition: { focusScope: ["message-input", "editable", "other"] },
  },

  // Navigation surfaces (navigation/surface-actions-host.tsx), unbound: buttons and the Command
  // Center run them. `hosts.open` is the sidebar's Hosts button (`openHosts(anchorRef)`): the hosts
  // feature registers it and shows the host picker at `context.anchor`, else as a sheet.
  "hosts.open": { title: "Hosts", keys: [] },
};

/** An action's label in a row menu (actionMenuTitle): its menu title, else its title. */
export function actionMenuTitle(id: string): string {
  const defaults = DEFAULT_ACTIONS[id];
  return defaults?.menuTitle ?? defaults?.title ?? id;
}

/** How long the first stroke of a chord waits for the next (CHORD_TIMEOUT_MS). */
export const CHORD_TIMEOUT_MS = 1500;
