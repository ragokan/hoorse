// The Board's search (PLAN-v2 §1.5): a Search button in the header tools and the field it opens under the header. The
// text is the Project view's `boardFilter`, which it reads through the plugin. ⌘F opens and focuses it while the page
// shows, Esc in the field clears it and closes it, and the field stays open while the user keeps it.
import { cleanup, effect, keymap, signal, untracked, View, type JSX } from "nsh";
import { usePageShown } from "../../../app";
import { IconButton, SearchField, type SearchFieldHandle } from "../../../ui";
import { boardFilter, clearBoardFilter, setBoardFilter } from "./state";

/** Whether the field is open. */
const opened = signal(false);
/** The mounted field's focus. */
let focusField: (() => void) | undefined;

/** Opens the field, or takes the focus into it when it is open. */
function openSearch(): void {
  if (untracked(opened)) focusField?.();
  else opened.set(true);
}

/** Clears every part of the filter and closes the field ("Clear filters"). */
export function clearFilters(): void {
  clearBoardFilter();
  opened.set(false);
}

export function BoardSearchButton(): JSX.Element {
  const on = () => opened();
  const press = () => {
    // Text keeps the field open (it is what filters); an empty field closes.
    if (on() && !boardFilter().text?.trim()) opened.set(false);
    else openSearch();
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

function SearchRow(props: { compact: boolean }): JSX.Element {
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
        value={boardFilter().text ?? ""}
        onChange={(text) => setBoardFilter({ text })}
        onEscape={() => {
          setBoardFilter({ text: "" });
          opened.set(false);
        }}
        placeholder="Search the project"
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

export function BoardSearchField(props: { compact: boolean }): JSX.Element {
  const shown = usePageShown();
  effect(() => {
    if (!shown()) return;
    cleanup(keymap.bind("mod+f", openSearch, { when: "always", overFocused: true }));
  });
  return (
    <If when={opened()}>
      <SearchRow compact={props.compact} />
    </If>
  );
}
