// History's filters, their options and the matching, with the store as signals persisted under
// "@hoorse:history-filters" (the folder is session state, not a preference, so it is not saved).
import { signal, Storage } from "nsh";
import { compareText, folderName, type SessionNode } from "../../../core";
import { isRecord } from "@hoorse/protocol/guards";

export const subagentOptions = [
  { value: "hide", label: "Hide subagents" },
  { value: "show", label: "Show subagents" },
] as const;
export const DAY_MS = 24 * 60 * 60 * 1000;
const AGE_PRESET_DAYS = [1, 7, 30, 90] as const;
const DEFAULT_CUSTOM_AGE_DAYS = 14;
export const MAX_CUSTOM_AGE_DAYS = 3650;
export type HistoryAge = "any" | "1" | "7" | "30" | "90" | "custom";
/** "Last active older than": a preset, or `custom` with the number of days in `ageDays`. */
export const ageOptions: readonly { value: HistoryAge; label: string }[] = [
  { value: "any", label: "Any age" },
  ...AGE_PRESET_DAYS.map((days) => ({
    value: String(days) as HistoryAge,
    label: `Older than ${days} ${days === 1 ? "day" : "days"}`,
  })),
  { value: "custom", label: "Older than…" },
];
export type HistorySubagents = (typeof subagentOptions)[number]["value"];

export interface HistoryFilters {
  subagents: HistorySubagents;
  age: HistoryAge;
  ageDays: number;
  /** `all`, or a folder key; folders come and go, so this one is not saved. */
  folder: string;
}

export const DEFAULT_HISTORY_FILTERS: HistoryFilters = {
  subagents: "hide",
  age: "any",
  ageDays: DEFAULT_CUSTOM_AGE_DAYS,
  folder: "all",
};

export const HISTORY_FILTERS_KEY = "@hoorse:history-filters";

const pick = <T extends string>(value: unknown, allowed: readonly { value: T }[], fallback: T): T =>
  allowed.some((option) => option.value === value) ? (value as T) : fallback;

/** A saved value read back field by field (the zod schema's `.catch` defaults). */
export function parseSavedFilters(raw: unknown): Omit<HistoryFilters, "folder"> {
  const saved = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const days = saved.ageDays;
  return {
    // Absent in state saved before these filters; the default hides them.
    subagents: pick(saved.subagents, subagentOptions, "hide"),
    age: pick(saved.age, ageOptions, "any"),
    ageDays:
      typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= MAX_CUSTOM_AGE_DAYS
        ? days
        : DEFAULT_CUSTOM_AGE_DAYS,
  };
}

const filtersSignal = signal<HistoryFilters>(DEFAULT_HISTORY_FILTERS);
const readySignal = signal(false);
/** Keys this build does not know, kept so preferences saved by newer builds survive. */
let unknownSaved: Record<string, unknown> = {};


/**
 * The saved text read back: zustand's `{ state, version }` or the bare state.
 * Each key that can't be read falls back to its default alone; a state that is no record (an array, text, null)
 * reads as nothing saved. The retired `background`, `archive` and `status` keys and the folder (session state) are dropped; `kept` is
 * the rest, keys this build does not know included, for the next save.
 */
export function readSavedFilters(text: string | null): { filters: HistoryFilters; kept: Record<string, unknown> } {
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const raw = isRecord(parsed) && "state" in parsed ? parsed.state : parsed;
  const { background: _retired, archive: _archive, status: _status, folder: _folder, ...kept } = isRecord(raw) ? raw : {};
  return { filters: { ...parseSavedFilters(kept), folder: "all" }, kept };
}

void Storage.getItem(HISTORY_FILTERS_KEY)
  .then((text) => {
    if (!text) return;
    const { filters, kept } = readSavedFilters(text);
    unknownSaved = kept;
    filtersSignal.set(filters);
  })
  .catch(() => {})
  .finally(() => readySignal.set(true));

/** The filters (reactive). */
export const historyFilters = (): HistoryFilters => filtersSignal();
/** Whether the saved filters have been read: the list waits for them (`usePersistHydrated`). */
export const historyFiltersReady = (): boolean => readySignal();

/** Merges `patch` into the filters and saves the preference part. */
export function setHistoryFilters(patch: Partial<HistoryFilters>): void {
  const next = { ...filtersSignal(), ...patch };
  filtersSignal.set(next);
  const { folder: _folder, ...saved } = next;
  void Storage.setItem(HISTORY_FILTERS_KEY, JSON.stringify({ state: { ...unknownSaved, ...saved }, version: 0 })).catch(() => {});
}

function isSubagentNode(node: SessionNode, root: boolean) {
  // An archived child can head the archive list while its active parent remains outside that list.
  return (!root || Boolean(node.parentServerId)) && Boolean(node.session.parentID);
}

type HistoryFilterInput = Partial<Pick<HistoryFilters, "subagents" | "age" | "ageDays" | "folder">>;

/** The key a folder filter and its menu use: the same directory on two hosts is two folders. */
export function historyFolderKey(node: Pick<SessionNode, "serverId" | "session">) {
  return JSON.stringify([node.serverId, node.session.location.directory]);
}

/** Days of the age filter, or null when it is off. A custom value outside 1..3650 is off too. */
export function historyAgeDays(filters: Pick<HistoryFilterInput, "age" | "ageDays">): number | null {
  if (filters.age === undefined || filters.age === "any") return null;
  const days = filters.age === "custom" ? filters.ageDays : Number(filters.age);
  return Number.isInteger(days) && days! >= 1 && days! <= MAX_CUSTOM_AGE_DAYS ? days! : null;
}

/** Strictly older: a session last active exactly N days ago is not yet older than N days. */
function isOlderThanDays(updated: number, days: number, now: number) {
  return updated < now - days * DAY_MS;
}

export function matchesHistoryFilters(
  node: SessionNode,
  filters: HistoryFilterInput,
  {
    searching = false,
    now = Date.now(),
    root = !node.session.parentID,
  }: {
    /** A search names what the user wants, so it looks through subagents too. */
    searching?: boolean;
    /** One clock for a whole pass, so a session cannot cross the age line between two rows. */
    now?: number;
    /** Position in the unfiltered tree; a missing native parent promotes its branch to a root. */
    root?: boolean;
  } = {},
) {
  const ageDays = historyAgeDays(filters);
  return (
    (ageDays === null || isOlderThanDays(node.session.time.updated, ageDays, now)) &&
    (filters.folder === undefined || filters.folder === "all" || filters.folder === historyFolderKey(node)) &&
    (searching || filters.subagents === "show" || !isSubagentNode(node, root))
  );
}

export interface HistoryFolderOption {
  value: string;
  label: string;
  count: number;
}

/**
 * One option per folder among `nodes`, named by its last path part. Two folders with the same name
 * add their parent, and a second host adds its label, so no two options read alike.
 */
export function historyFolderOptions(
  nodes: readonly SessionNode[],
  hostLabel: (serverId: string) => string,
  multipleHosts: boolean,
): HistoryFolderOption[] {
  const folders = new Map<string, { node: SessionNode; count: number }>();
  for (const node of nodes) {
    const key = historyFolderKey(node);
    const entry = folders.get(key);
    if (entry) entry.count += 1;
    else folders.set(key, { node, count: 1 });
  }
  const names = new Map<string, number>();
  for (const { node } of folders.values()) {
    const name = folderName(node.session.location.directory);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return [...folders.entries()]
    .map(([value, { node, count }]) => {
      const directory = node.session.location.directory;
      const name = folderName(directory);
      const parent = folderName(directory.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, ""));
      let label = (names.get(name) ?? 0) > 1 && parent ? `${name} (${parent})` : name;
      if (multipleHosts) label = `${label} · ${hostLabel(node.serverId)}`;
      return { value, label, count };
    })
    .sort((a, b) => compareText(a.label, b.label, { numeric: true }));
}

export interface ActiveHistoryFilter {
  kind: "subagents" | "age" | "folder";
  label: string;
  /** What clears it: the default for each key it owns. */
  clear: Partial<HistoryFilters>;
}

/** The filters that differ from the default, for the summary row's removable chips. */
export function activeHistoryFilters(
  filters: HistoryFilters,
  folderLabel: (key: string) => string | undefined,
): ActiveHistoryFilter[] {
  const active: ActiveHistoryFilter[] = [];
  const days = historyAgeDays(filters);
  if (days !== null)
    active.push({ kind: "age", label: `Older than ${days} ${days === 1 ? "day" : "days"}`, clear: { age: "any" } });
  if (filters.folder !== "all")
    active.push({
      kind: "folder",
      label: `Folder: ${folderLabel(filters.folder) ?? "no sessions left"}`,
      clear: { folder: "all" },
    });
  if (filters.subagents === "show") active.push({ kind: "subagents", label: "Subagents shown", clear: { subagents: "hide" } });
  return active;
}
