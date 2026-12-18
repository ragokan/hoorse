// The Board's search (PLAN-v2 §1.5): a Search button in the header tools and the field it opens, under the header on
// every view. The text is the view's `boardFilter`; each view applies it where its items are (My work, Sessions and
// Pull requests on the device, the Project view through the plugin). ⌘F opens and focuses it while the page shows, Esc
// in the field clears it and closes it, and the field stays open while the user keeps it.
import { cleanup, effect, keymap, signal, untracked, View, type JSX } from "nsh";
import type { BoardView } from "../../../app/navigation/routes";
import { usePageShown } from "../../../app";
import { IconButton, SearchField, type SearchFieldHandle } from "../../../ui";
import { boardFilter, clearBoardFilter, setBoardFilter } from "./state";

const PLACEHOLDER: Record<BoardView, string> = {
  mine: "Search My work",
  project: "Search the project",
  sessions: "Search sessions",
  pulls: "Search pull requests",
};

/** Which views have their field open (a view's own, so switching views doesn't carry a field along). */
const opened = signal<Readonly<Partial<Record<BoardView, boolean>>>>({});
/** The mounted field's focus (one view's field is mounted at a time). */
let focusField: (() => void) | undefined;

const isOpen = (view: BoardView): boolean => opened()[view] === true;

function setOpen(view: BoardView, open: boolean): void {
  opened.set({ ...untracked(opened), [view]: open });
}

/** Opens `view`'s field, or takes the focus into it when it is open. */
function openSearch(view: BoardView): void {
  if (untracked(() => isOpen(view))) focusField?.();
  else setOpen(view, true);
}

/** Clears every part of `view`'s filter and closes its field ("Clear filters"). */
export function clearFilters(view: BoardView): void {
  clearBoardFilter(view);
  setOpen(view, false);
}

export function BoardSearchButton(props: { view: BoardView; compact: boolean }): JSX.Element {
  const on = () => isOpen(props.view);
  const press = () => {
    // Text keeps the field open (it is what filters); an empty field closes.
    if (on() && !boardFilter(props.view).text?.trim()) setOpen(props.view, false);
    else openSearch(props.view);
  };
  return (
    <IconButton
      icon="search"
      accessibilityLabel="Search"
      tooltip="Search"
      shortcut={["mod", "f"]}
      active={on()}
      testID="board-search-button"
      onPress={press}
    />
  );
}

function SearchRow(props: { view: BoardView; compact: boolean }): JSX.Element {
  let field: SearchFieldHandle | undefined;
  const focus = () => field?.focus();
  focusField = focus;
  cleanup(() => {
    if (focusField === focus) focusField = undefined;
  });
  return (
    <View class={props.compact ? "flex-row px-3 pb-2" : "flex-row px-4 pt-3 md:px-5"} testID="board-search">
      <SearchField
        autoFocus
        value={boardFilter(props.view).text ?? ""}
        onChange={(text) => setBoardFilter(props.view, { text })}
        onEscape={() => {
          setBoardFilter(props.view, { text: "" });
          setOpen(props.view, false);
        }}
        placeholder={PLACEHOLDER[props.view]}
        clearAccessibilityLabel="Clear search"
        boxTestID="board-search-box"
        testID="board-search-input"
        clearTestID="board-search-clear"
        ref={(handle) => {
          field = handle;
        }}
      />
    </View>
  );
}

export function BoardSearchField(props: { view: BoardView; compact: boolean }): JSX.Element {
  const shown = usePageShown();
  effect(() => {
    if (!shown()) return;
    cleanup(keymap.bind("mod+f", () => openSearch(untracked(() => props.view)), { when: "always", overFocused: true }));
  });
  return (
    <Each of={isOpen(props.view) ? [props.view] : []}>
      {(view) => <SearchRow view={view()} compact={props.compact} />}
    </Each>
  );
}
