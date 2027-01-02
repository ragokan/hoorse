// Option logic for the combobox: ranking by the shared text match.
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
