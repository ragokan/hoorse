// The completion triggers and their rows: `@` files, `/` commands at the start of the message, `$` skills (skill-mention.ts),
// `#` issues and pull requests (hash-mention.ts).
import { compareText } from "../../../core";
import { householdChrome } from "../../../app/layout/household-chrome";
import { compareMatchScores, type MatchScore, scoreTextFields } from "@hoorse/protocol/search/text-match";
import type { HashItem } from "@hoorse/protocol/work";
import { findActiveHashMention } from "./hash-mention";
import { findActiveMention, type MentionRange } from "./mention";
import { findActiveSkillMention } from "./skill-mention";

export interface AutocompleteOption {
  id: string;
  label: string;
  detail?: string;
  description?: string;
  kind?: "command" | "skill" | "file" | "directory" | "issue" | "pr";
  /** A `#` row's issue or pull request. */
  item?: HashItem;
  /** A `#` row's repository name, when more than one repository is in play. */
  repo?: string;
}

/** A command as the `/` list lists it (command.list, or one of the app's own: client-commands.ts). */
export interface CommandEntry {
  name: string;
  description?: string;
  /** One of the app's own commands. */
  kind?: "client";
  /** Other names that match it (client commands, a skill's name). */
  aliases?: readonly string[];
}

/** rankByMatchScore with compareText for ties (QuickJS's localeCompare ignores case rules). */
function rankByMatchScore<Item>(items: readonly Item[], scoreOf: (item: Item) => MatchScore | null, labelOf: (item: Item) => string): Item[] {
  return items
    .flatMap((item) => {
      const score = scoreOf(item);
      return score ? [{ item, score }] : [];
    })
    .sort((a, b) => compareMatchScores(a.score, b.score) || compareText(labelOf(a.item), labelOf(b.item)))
    .map((entry) => entry.item);
}

export function filterAndRankCommandEntries<Entry extends CommandEntry>(entries: readonly Entry[], query: string): Entry[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) return [...entries];
  return rankByMatchScore(entries, (entry) => scoreTextFields(normalizedQuery, [entry.name, ...(entry.aliases ?? [])]), (entry) => entry.name);
}

const INVALID_SLASH_COMMAND_QUERY_CHARS = /[/\s\n\r\t"']/;

/**
 * The command being typed at the start of the message. A command runs only from there, so a `/`
 * further in is text, and the list opens for it no more than for a path.
 */
export function findActiveSlashCommand(input: { text: string; cursorIndex: number }): MentionRange | null {
  return findActiveMention({
    ...input,
    trigger: "/",
    endsQuery: INVALID_SLASH_COMMAND_QUERY_CHARS,
    canStart: (text, at) => text.slice(0, at).trim() === "",
  });
}

const INVALID_MENTION_QUERY_CHARS = /[\s\n\r\t"'<>]/;

export function findActiveFileMention(input: { text: string; cursorIndex: number }): MentionRange | null {
  return findActiveMention({
    ...input,
    trigger: "@",
    endsQuery: INVALID_MENTION_QUERY_CHARS,
    // Skip an @ that looks like part of an email address (a local-part character before it).
    canStart: (text, at) => at === 0 || !/[\w+]/.test(text[at - 1]!),
  });
}

export function formatQuotedFileMentionPath(relativePath: string): string {
  return `"${relativePath.replace(/"/g, '\\"')}"`;
}

export type CompletionKind = "file" | "command" | "skill" | "hash";

export interface ActiveTrigger {
  kind: CompletionKind;
  range: MentionRange;
}

// In the order they win when more than one is open at the caret.
const FINDERS = [
  ["file", findActiveFileMention],
  ["command", findActiveSlashCommand],
  ["skill", findActiveSkillMention],
  ["hash", findActiveHashMention],
] as const;

// Trustme's household chats offer no @file, $skill or /command lists (their chrome sets codingTools false).
/** What the caret is typing: an @file, the message's leading /command, a $skill or a #issue. */
export function activeTrigger(text: string, caret: number | null): ActiveTrigger | null {
  if (!householdChrome().codingTools || caret === null) return null;
  for (const [kind, find] of FINDERS) {
    const range = find({ text, cursorIndex: caret });
    if (range) return { kind, range };
  }
  return null;
}

/** buildCommandAutocompleteOptions: the list is drawn above the input, so the best match is last (orderAutocompleteOptions). */
export function buildCommandOptions(input: { entries: readonly CommandEntry[]; query: string }): AutocompleteOption[] {
  return filterAndRankCommandEntries(input.entries, input.query)
    .map((entry) => ({ id: entry.name, label: `/${entry.name}`, description: entry.description, kind: "command" as const }))
    .reverse();
}

/**
 * Skills the `$` list offers, best match nearest the composer (buildSkillAutocompleteOptions). A skill's name ranks
 * beside its ID, so `$Parity` finds `parity-helper`.
 */
export function buildSkillOptions(input: {
  skills: readonly { id: string; name: string; description?: string }[];
  query: string;
}): AutocompleteOption[] {
  const entries = input.skills.map((skill) => ({ skill, name: skill.id, aliases: skill.name === skill.id ? [] : [skill.name] }));
  return filterAndRankCommandEntries(entries, input.query)
    .map(({ skill }) => ({ id: skill.id, label: `$${skill.id}`, description: skill.description ?? skill.name, kind: "skill" as const }))
    .reverse();
}

/** The file rows: the host's order, reversed so the best match sits next to the input. */
export function buildFileOptions(entries: readonly { path: string; type: "file" | "directory" }[]): AutocompleteOption[] {
  return entries.map((entry) => ({ id: entry.path, label: entry.path, kind: entry.type })).reverse();
}

/**
 * The `#` rows, best match last like the other lists: the plugin's order (a typed number first, then newest first) read
 * from the bottom up. `showRepo` (more than one repository in the folder) adds each row's repository name.
 */
export function buildHashOptions(items: readonly HashItem[], showRepo: boolean): AutocompleteOption[] {
  return items
    .map((item) => ({
      id: `${item.repo}#${item.number}`,
      label: `#${item.number}`,
      description: item.title,
      kind: item.kind,
      item,
      ...(showRepo ? { repo: item.repo.slice(item.repo.indexOf("/") + 1) } : {}),
    }))
    .reverse();
}

/**
 * The rows of an earlier query's answer that `query` still names, by the plugin's rule (a number's start, or a part of the
 * title) with a typed whole number first. The list shows them while the answer for `query` is awaited, so a keystroke never
 * leaves a row the text no longer names, one that Tab would pick: `#70`'s merged pull request while `#701` is typed.
 */
export function narrowHashItems(items: readonly HashItem[], query: string): HashItem[] {
  const text = query.trim().toLowerCase();
  if (text === "") return [...items];
  const digits = /^\d+$/.test(text);
  return items
    .filter((item) => (digits ? String(item.number).startsWith(text) : item.title.toLowerCase().includes(text)))
    .toSorted((a, b) => Number(String(b.number) === text) - Number(String(a.number) === text));
}

/** The `$` list shows no empty row (it only shows with a match), so a skill reads as no mode, as `/` does. */
export function resolveAutocompleteEmptyText(mode: CompletionKind | null): string {
  if (mode === "hash") return "No issues or pull requests found";
  return mode === "file" ? "No files or directories found" : "No commands found";
}

export function resolveAutocompleteLoadingText(mode: CompletionKind | null): string {
  if (mode === "hash") return "Searching GitHub...";
  return mode === "file" ? "Searching folder..." : "Loading commands...";
}

/** The detail line's text with bolt glyphs removed. */
export function removeBoltGlyphs(value?: string): string | undefined {
  if (!value) return value;
  const cleaned = value.replace(/\u26A1|\uFE0F/gu, "").trim();
  return cleaned.length > 0 ? cleaned : undefined;
}
