// History's multi-select (click, Cmd/Ctrl+click toggles, Shift+click ranges, Select all), with the
// state as a signal.
import { signal } from "nsh";
import type { SessionNode } from "../../../core";

/** The key one History row has: the same session ID on two hosts is two rows. */
export function historySessionKey(node: Pick<SessionNode, "serverId" | "session">): string {
  return JSON.stringify([node.serverId, node.session.id]);
}

export interface HistorySelectionState {
  selected: ReadonlySet<string>;
  /** Where the next Shift range starts: the row last clicked or toggled. */
  anchor: string | null;
  /** Touch selection mode: checkboxes show and a tap toggles, even with nothing selected yet. */
  touchMode: boolean;
}

export const EMPTY_SELECTION: HistorySelectionState = { selected: new Set(), anchor: null, touchMode: false };

export function selectOnly(state: HistorySelectionState, key: string): HistorySelectionState {
  return { ...state, selected: new Set([key]), anchor: key };
}

export function toggleKey(state: HistorySelectionState, key: string): HistorySelectionState {
  const selected = new Set(state.selected);
  if (selected.has(key)) selected.delete(key);
  else selected.add(key);
  return { ...state, selected, anchor: key };
}

/**
 * Shift+click: every row from the anchor to `key` in the order shown, inclusive. It replaces the
 * selection, and `additive` (Shift with Cmd/Ctrl) keeps the rows already chosen. Without an anchor
 * on screen, the click is a plain selection of that row.
 */
export function selectRange(
  state: HistorySelectionState,
  orderedKeys: readonly string[],
  key: string,
  additive = false,
): HistorySelectionState {
  const from = state.anchor === null ? -1 : orderedKeys.indexOf(state.anchor);
  const to = orderedKeys.indexOf(key);
  if (to < 0) return state;
  if (from < 0) return selectOnly(state, key);
  const [start, end] = from <= to ? [from, to] : [to, from];
  const selected = new Set(additive ? state.selected : []);
  for (const entry of orderedKeys.slice(start, end + 1)) selected.add(entry);
  return { ...state, selected, anchor: state.anchor };
}

/** Everything the filters match, not only the rows the list has painted. */
export function selectAllKeys(state: HistorySelectionState, orderedKeys: readonly string[]): HistorySelectionState {
  return {
    ...state,
    selected: new Set(orderedKeys),
    anchor: state.anchor !== null && orderedKeys.includes(state.anchor) ? state.anchor : null,
  };
}

export interface ClickModifiers {
  shift: boolean;
  /** Cmd on Mac, Ctrl elsewhere. */
  toggle: boolean;
}

/** Modifier keys of a row press (NSH's `PressEvent.modifiers`). */
export function pressModifiers(event: { modifiers?: { shift?: boolean; platform?: boolean; control?: boolean } } | undefined): ClickModifiers {
  const modifiers = event?.modifiers;
  return { shift: Boolean(modifiers?.shift), toggle: Boolean(modifiers?.platform || modifiers?.control) };
}

/**
 * What pressing a row does. With no selection a plain press opens the session, as it always has;
 * a modifier or the checkbox starts selecting. With a selection, a plain press selects only that
 * row on a pointer device and toggles it on touch.
 */
export function rowPressIntent(
  active: boolean,
  touchMode: boolean,
  modifiers: ClickModifiers,
): "open" | "only" | "toggle" | "range" | "range-add" {
  if (modifiers.shift) return modifiers.toggle ? "range-add" : "range";
  if (modifiers.toggle) return "toggle";
  if (!active) return "open";
  return touchMode ? "toggle" : "only";
}

function filterSet(set: ReadonlySet<string>, keep: ReadonlySet<string>) {
  const next = new Set<string>();
  for (const key of set) if (keep.has(key)) next.add(key);
  return next;
}

/** The selection without any key `keys` no longer holds; the same state when nothing is lost. */
export function pruned(state: HistorySelectionState, keys: ReadonlySet<string>): HistorySelectionState {
  for (const key of state.selected)
    if (!keys.has(key))
      return {
        ...state,
        selected: filterSet(state.selected, keys),
        anchor: state.anchor !== null && keys.has(state.anchor) ? state.anchor : null,
      };
  return state;
}

/** `useHistorySelection` as signals: call in a component body with the shown order (reactive). */
export function createHistorySelection(orderedKeys: () => readonly string[]) {
  const raw = signal<HistorySelectionState>(EMPTY_SELECTION);
  // A row the filters, a delete or a refresh took away is no longer selected, and does not come
  // back selected when the filters do.
  const state = () => {
    const current = raw();
    const next = pruned(current, new Set(orderedKeys()));
    if (next !== current) queueMicrotask(() => raw.set(pruned(raw(), new Set(orderedKeys()))));
    return next;
  };
  const update = (change: (s: HistorySelectionState) => HistorySelectionState) => raw.set(change(state()));
  return {
    selected: () => state().selected,
    count: () => state().selected.size,
    active: () => state().selected.size > 0 || state().touchMode,
    touchMode: () => state().touchMode,
    isSelected: (key: string) => state().selected.has(key),
    only: (key: string) => update((s) => selectOnly(s, key)),
    toggle: (key: string) => update((s) => toggleKey(s, key)),
    range: (key: string, additive = false) => update((s) => selectRange(s, orderedKeys(), key, additive)),
    selectAll: () => update((s) => selectAllKeys(s, orderedKeys())),
    clear: () => raw.set(EMPTY_SELECTION),
    enterTouchMode: (key: string) => update((s) => toggleKey({ ...s, touchMode: true }, key)),
    replace: (keys: Iterable<string>) => update((s) => ({ ...s, selected: new Set(keys), anchor: null })),
  };
}

export type HistorySelection = ReturnType<typeof createHistorySelection>;

/** What a row's press, its checkbox and a long press do. */
export function rowSelectionHandlers(selection: HistorySelection | undefined, key: string, open: () => void) {
  return {
    onPress(event?: Parameters<typeof pressModifiers>[0]) {
      if (!selection) return open();
      const intent = rowPressIntent(selection.active(), selection.touchMode(), pressModifiers(event));
      if (intent === "open") open();
      else if (intent === "only") selection.only(key);
      else if (intent === "toggle") selection.toggle(key);
      else selection.range(key, intent === "range-add");
    },
    onCheckboxPress(event?: Parameters<typeof pressModifiers>[0]) {
      if (!selection) return;
      const { shift, toggle } = pressModifiers(event);
      if (shift) selection.range(key, toggle);
      else selection.toggle(key);
    },
    onLongPress: selection ? () => selection.enterTouchMode(key) : undefined,
  };
}
