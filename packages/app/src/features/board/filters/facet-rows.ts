// The rows of the Label and Assignee menus (PLAN-v2 §1.5): the facets with their counts, the top 30 (plus any value that
// is picked but fell out of them, so it can be unpicked), and for Assignee the viewer first and "No assignee" last.
import { NO_ASSIGNEE, type BoardFacet } from "@hoorse/protocol/board";

/** How many facet values a menu lists before "Clear". */
export const FACET_ROWS_MAX = 30;

export interface FacetRow {
  /** What the filter holds: the label, the login or `@none`. */
  value: string;
  /** What the row says. */
  label: string;
  count: number;
  selected: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const has = (values: readonly string[], value: string) => values.some((entry) => same(entry, value));

/** `picked` with `value` added, or taken out when it is there (case-insensitive). */
export function toggled(picked: readonly string[] | undefined, value: string): string[] {
  const list = picked ?? [];
  return has(list, value) ? list.filter((entry) => !same(entry, value)) : [...list, value];
}

/** Values that are picked and not among `rows`, as rows of their own (count 0 when the facets don't know them). */
function pickedBeyond(facets: readonly BoardFacet[], picked: readonly string[], rows: readonly FacetRow[]): FacetRow[] {
  return picked
    .filter((value) => !rows.some((row) => same(row.value, value)))
    .map((value) => ({ value, label: value, count: facets.find((facet) => same(facet.value, value))?.count ?? 0, selected: true }));
}

/** The Label menu's rows: the facets in their order, the top `FACET_ROWS_MAX`, then picked values beyond them. */
export function labelRows(facets: readonly BoardFacet[], picked: readonly string[] = []): FacetRow[] {
  const rows = facets.slice(0, FACET_ROWS_MAX).map((facet) => ({ value: facet.value, label: facet.value, count: facet.count, selected: has(picked, facet.value) }));
  return [...rows, ...pickedBeyond(facets, picked, rows)];
}

/** The Assignee menu's rows: "You" first, the others by count, "No assignee" last. `login` is the viewer's. */
export function assigneeRows(facets: readonly BoardFacet[], picked: readonly string[] = [], login: string | null = null): FacetRow[] {
  const me = login ? facets.find((facet) => same(facet.value, login)) : undefined;
  const none = facets.find((facet) => facet.value === NO_ASSIGNEE);
  const others = facets.filter((facet) => facet !== me && facet !== none).slice(0, FACET_ROWS_MAX);
  const row = (facet: BoardFacet, label = facet.value): FacetRow => ({ value: facet.value, label, count: facet.count, selected: has(picked, facet.value) });
  const rows = [...(me ? [row(me, "You")] : []), ...others.map((facet) => row(facet)), ...(none ? [row(none, "No assignee")] : [])];
  return [...rows, ...pickedBeyond(facets, picked, rows).map((entry) => (entry.value === NO_ASSIGNEE ? { ...entry, label: "No assignee" } : entry))];
}
