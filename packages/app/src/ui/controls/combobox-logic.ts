// The source combobox's option logic (components/ui/combobox-options.ts, combobox-keyboard.ts and
// combobox.tsx `resolveInitialActiveIndex`): ranking by the shared text match, the highlighted row's
// arrow-key walk (wrapping), and where the highlight starts.
import { rankByMatchScore, scoreTextFields, type MatchScore } from "@hoorse/protocol/search/text-match";

export interface ComboboxMatchable {
  value: string;
  label: string;
  description?: string;
  /** More text to match, not shown. */
  searchText?: string;
}

const SECONDARY_TEXT_FALLBACK_TIER = 99;

function scoreOption(option: ComboboxMatchable, search: string): MatchScore | null {
  const best = scoreTextFields(search, [option.label, option.value]);
  if (best) return best;
  const secondary = option.searchText
    ? [option.label, option.value, option.description ?? "", option.searchText]
    : [option.description ?? ""];
  const score = scoreTextFields(search, secondary);
  return score ? { ...score, tier: score.tier + SECONDARY_TEXT_FALLBACK_TIER } : null;
}

/**
 * The options a query keeps, best match first (label and value, then the description and `searchText`
 * a tier lower); all of them, in order, for an empty query. The query is trimmed and lowercased.
 */
export function rankComboboxOptions<T extends ComboboxMatchable>(options: readonly T[], query: string): T[] {
  const search = query.trim().toLowerCase();
  if (!search) return [...options];
  return rankByMatchScore([...options], (option) => scoreOption(option, search), (option) => option.label);
}

/** The highlight after an arrow key: wraps at both ends; from none, Down goes to the first and Up to the last. */
export function nextComboboxIndex(current: number, count: number, key: "down" | "up"): number {
  if (count <= 0) return -1;
  if (current < 0) return key === "down" ? 0 : count - 1;
  const at = current % count;
  return key === "down" ? (at + 1) % count : (at - 1 + count) % count;
}

/**
 * Where the highlight starts: the first row while searching, else the chosen value's row, else the first. With
 * `highlightFirst` false (ComboboxPopover's prop) only a chosen value's row starts highlighted: none while searching
 * or with no value chosen.
 */
export function initialComboboxIndex(
  visible: readonly ComboboxMatchable[],
  query: string,
  value: string | null | undefined,
  highlightFirst = true,
): number {
  if (visible.length === 0) return -1;
  const selected = value == null ? -1 : visible.findIndex((option) => option.value === value);
  if (!highlightFirst) return selected;
  if (query.trim()) return 0;
  return selected >= 0 ? selected : 0;
}