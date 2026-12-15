// The help dialog's rows: each row's title, section, note and search keywords, and Help's order within a
// section, come from the shell's catalog (`DEFAULT_ACTIONS`); the search (filterShortcutHelpSections) also
// matches macOS aliases. Shortcuts can't be rebound: Help lists the shipped keys.
import { DEFAULT_ACTIONS, SHORTCUT_SECTIONS, type ShortcutSectionId } from "../../app";
import { formatShortcut } from "../../ui";
import { keystrokeChord } from "../palette/logic/shortcut-keys";

/**
 * The source's help id (a catalog key, the row's testID) of each action Help lists, with the keys shown
 * instead of the binding's own (`defaultDisplayKeys`: the `Digit` wildcard, `Shift+?`). Titles, sections,
 * notes, keywords and the order come from `DEFAULT_ACTIONS`.
 */
const HELP_IDS: Readonly<Record<string, { id: string; displayKeys?: string[] }>> = {
  "command-center.toggle": { id: "command-center-toggle" },
  "command-center.files": { id: "command-center-files" },
  "shortcuts.dialog.toggle": { id: "show-shortcuts", displayKeys: ["?"] },
  "settings.toggle": { id: "toggle-settings" },
  "agent.new": { id: "new-agent" },
  "session.new": { id: "new-workspace" },
  "session.navigate.index": { id: "session-jump-index", displayKeys: ["mod", "1-9"] },
  "session.navigate.previous": { id: "session-previous" },
  "session.navigate.next": { id: "session-next" },
  "session.mark-done": { id: "session-mark-done" },
  "session.rename": { id: "session-rename" },
  "session.prompt-jump": { id: "session-prompt-jump" },
  "session.archive": { id: "session-archive" },
  "session.pin": { id: "session-pin" },
  "history.select-all": { id: "history-select-all" },
  "message-input.send": { id: "send-message", displayKeys: ["Enter"] },
  "message-input.focus": { id: "focus-message-input" },
  "message-input.model-toggle": { id: "toggle-model-picker" },
  "message-input.effort-cycle": { id: "cycle-effort" },
  "message-input.mode-cycle": { id: "cycle-agent-mode" },
  "session.interrupt": { id: "agent-interrupt" },
  "session.background": { id: "session-background" },
  "folder.tab.target.files": { id: "folder-tab-target-files" },
  "folder.tab.close.current": { id: "folder-tab-close-current" },
  "folder.tab.navigate.previous": { id: "folder-tab-prev" },
  "folder.tab.navigate.next": { id: "folder-tab-next" },
  "sidebar.toggle.left": { id: "toggle-left-sidebar" },
  "sidebar.toggle.right": { id: "toggle-right-sidebar" },
  "sidebar.toggle.both": { id: "toggle-both-sidebars" },
  "folder.focus.toggle": { id: "toggle-focus" },
};

export interface ShortcutHelpRow {
  id: string;
  label: string;
  /** The keys to draw, or null for "Not set". */
  chord: string[][] | null;
  note?: string;
  /** Search text that Help does not show. */
  keywords: readonly string[];
}

export interface ShortcutHelpSection {
  id: ShortcutSectionId;
  title: string;
  rows: ShortcutHelpRow[];
}

/**
 * A row's keys (`displayChordForBinding`): its display keys where it has them (a key the composer handles has no
 * binding, only them), else its first combo; none for a binding without a combo.
 */
function rowChord(keys: readonly string[], displayKeys: string[] | undefined): string[][] | null {
  if (displayKeys) return [displayKeys];
  if (keys.length === 0) return null;
  return keystrokeChord(keys[0]!);
}

/**
 * The dialog's sections, as Settings › Shortcuts lists them too: every catalog action with a Help section, in
 * the catalog's order, with its shipped keys ("Not set" for none). Side chat has no section; New terminal and
 * Changes are gone with terminals and Git.
 */
export function buildShortcutHelpSections(): ShortcutHelpSection[] {
  const actions = Object.entries(DEFAULT_ACTIONS);
  return SHORTCUT_SECTIONS.flatMap((section) => {
    const rows = actions
      .filter(([, defaults]) => defaults.section === section.id)
      .map(([action, defaults]): ShortcutHelpRow => {
        const help = HELP_IDS[action];
        return {
          id: help?.id ?? action,
          label: defaults.title,
          chord: rowChord(defaults.keys, help?.displayKeys),
          ...(defaults.note ? { note: defaults.note } : {}),
          keywords: defaults.keywords ?? [],
        };
      });
    return rows.length ? [{ id: section.id, title: section.title, rows }] : [];
  });
}// ── Search (shortcut-help-search.ts, macOS spellings) ─────────────────────────────────────────

/** Alternative spellings for one combo, so "cmd k" and "command+k" both find ⌘K. */
function shortcutSearchAliases(keys: readonly string[]): string {
  const aliases = keys.map((key) => {
    if (key === "mod" || key === "meta") return ["cmd", "command"];
    if (key === "alt") return ["alt", "option"];
    return [key];
  });
  const combinations = aliases.reduce<string[][]>(
    (prefixes, choices) => prefixes.flatMap((prefix) => choices.map((choice) => [...prefix, choice])),
    [[]],
  );
  return combinations.flatMap((combination) => [combination.join(" "), combination.join("+")]).join(" ");
}

/** Search text for one row's keys, built per combo and joined. */
export function shortcutSearchText(chord: string[][]): string {
  return chord.flatMap((combo) => [combo.join(" "), formatShortcut(combo), shortcutSearchAliases(combo)]).join(" ");
}

/**
 * The sections narrowed to a query, matching on the row's label, its note, its keywords, and every spelling
 * of the keys that fire it. A section whose own title matches keeps all of its rows.
 */
export function filterShortcutHelpSections(sections: readonly ShortcutHelpSection[], query: string): ShortcutHelpSection[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [...sections];
  return sections.flatMap((section) => {
    if (section.title.toLowerCase().includes(normalizedQuery)) return [section];
    const rows = section.rows.filter((row) => {
      const searchText = [row.label, row.note, ...row.keywords, row.chord ? shortcutSearchText(row.chord) : null]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return searchText.includes(normalizedQuery);
    });
    return rows.length > 0 ? [{ ...section, rows }] : [];
  });
}
