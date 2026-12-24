// A searchable picker on desktop (the host and project pickers, the composer's pickers): a popover against the
// trigger or an anchor in the combobox surface, a search row on top, the matching options ranked (the app's
// ranking, over NSH's Command), the one highlighted row moved by the arrow keys or the pointer and chosen by Return,
// an empty line, and a footer. With neither a trigger nor an anchor it is the anchorless picker: a dialog (the host
// chooser), and in the compact layout (phones) a sheet: their search sits in the dialog's header, outside Command, so
// their rows and keys are ComboboxDialogList's.
import { computed, effect, type JSX, keymap, Scroll, type ScrollRef, signal, untracked, View, type ViewRef } from "nsh";
import { Command, type CommandRef, Popover as BasePopover } from "nsh/base";
import { Icon } from "../icons/Icon";
import { AnchoredPopup, type PopoverAnchor } from "./anchored-popup";
import { popupAnimationProps } from "./popover";
import { type PopupAnimation } from "../motion";
import { UiText } from "../text";
import { initialComboboxIndex, nextComboboxIndex, rankComboboxOptions } from "./combobox-logic";
import { Pressable } from "./pressable";
import { LIST_POPUP_CLASS, ListRow, type SelectOption } from "./select";
import { cx } from "./shared";
import { type SnapPoint, useSheetHiddenBottom } from "../mobile/bottom-sheet";
import { density, layoutClass } from "../mobile/sizing";
import { isCompact } from "../../app/platform/form-factor";
import { dismissKeyboardOnOpen } from "../mobile/keyboard";
import { HideTooltipsWhile } from "./tooltip";
import { Dialog } from "./dialog";
import { bareInputClass, SearchInput } from "./inline-input";

export interface ComboboxOption extends SelectOption {
  /** More text the search matches, not shown. */
  searchText?: string;
  /** After the check (`trailingSlot`). */
  trailing?: JSX.Element;
  /**
   * A button at the row's end, after the check: the row keeps a 14 pt slot for it and
   * the action floats over it, 34 pt wide (14 + 8 + 12) and as tall as the row, beside the row's button rather than
   * in it, so pressing it never presses the row and hovering it leaves the row unhighlighted.
   */
  trailingAction?: JSX.Element;
}

const ROW_BASE_CLASS = "group flex-row items-center px-3 py-2 hover:bg-surface1 active:bg-surface1 disabled:opacity-55";
/** A row (`comboboxItem`): min 36, padding 12 × 8, gap 8, `surface1` while hovered, pressed or highlighted. */
export const COMBOBOX_ROW_CLASS = `min-h-9 ${ROW_BASE_CLASS}`;
/** A `touchRows` row: the density's row height (44 pt touch, 36 pt pointer, by breakpoint) and 4 pt side and bottom margins. */
const COMBOBOX_TOUCH_ROW_CLASS = `${layoutClass("min-h", density.rowHeight)} mx-1 mb-1 ${ROW_BASE_CLASS}`;
const ROW_HIGHLIGHT = { on: "bg-surface1", off: "" } as const;
/** A `Command` row: the content carries the padding (the trailing action floats over its whole height), `surface1` while highlighted. */
const COMBOBOX_ITEM_CLASS = "group focus:bg-surface1 disabled:opacity-55";

/** The search row (`searchInputContainer`): `surface1`, padding 12 sides, a 1 pt `border` line below. */
export const COMBOBOX_SEARCH_ROW_CLASS = "flex-row items-center gap-2 border-b border-border bg-surface1 px-3";

export interface ComboboxPopoverProps {
  /**
   * What opens it, which it is placed against (a `DropdownTrigger`, a toolbar label, a badge). With `anchor` it is
    * drawn as it is and opens nothing (optional). With neither, it is a dialog opened by `open`.
    */
  trigger?: JSX.Element;
  /** The title of its dialog and of its compact sheet (`title`; default "Select"). */
  title?: string;
  /** The dialog's width (the host chooser's 640; default the dialog's 520). */
  dialogWidth?: number;
  /**
   * Placed against this instead of the trigger: an existing view (its ref), a point or a
   * box in the root view. Open it with `open`; a press outside (not on the anchor view) and Escape close it through
   * `onOpenChange`. Read when it is made.
   */
  anchor?: PopoverAnchor;
  options: readonly ComboboxOption[];
  /** The chosen value: its row shows the check and is highlighted first. */
  value?: string | null;
  /** A row was chosen (a press or Return), the chosen one too; it closes. */
  onSelect: (value: string) => void;
  /** Open (controlled), with `onOpenChange`; without it the picker keeps its own state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The search row (default true). */
  searchable?: boolean;
  /** Default "Search...". */
  searchPlaceholder?: string;
  /** What screen readers call the search field (default the placeholder). */
  searchAccessibilityLabel?: string;
  /** The dialog's search field. The popover's is Command's and takes no test id: find it by its accessibility label. */
  searchTestID?: string;
  /**
   * The dialog's rows: opening, or a new search, with no row chosen highlights the first row (default true). False:
   * nothing is highlighted until an arrow key moves the highlight; Return still chooses the first row. The popover's
   * Command always highlights the first row of a new search.
   */
  highlightFirst?: boolean;
  /**
   * Rows take the touch height (`density.rowHeight`: 44 pt below md, 36 pt above) with 4 pt side and bottom margins,
   * as the host chooser's rows did on native. Default false: 36 pt rows, no margins.
   */
  touchRows?: boolean;
  /** Shown while no row is (default "No options match your search."); "" shows nothing. */
  emptyText?: string;
  /** Under the rows, after a 1 pt `border` line (an error, an action). */
  footer?: JSX.Element;
  /**
   * How the popover comes and goes (default `"none"`: it shows at once once placed and
   * goes at once). See `PopupAnimation`.
   */
  animation?: PopupAnimation;
  /** Default below, start-aligned (`desktopPlacement="bottom-start"`). */
  placement?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** Gap to the trigger (default 4). */
  offset?: number;
  /** Kept from the safe area's edges, sliding along its side (default 8). */
  margin?: number;
  /**
   * With `anchor`: the other side when only that one has room (default true).
   * `false` keeps it on its side, its height capped to the room there.
   */
  flip?: boolean;
  /** The least it is wide, border included (`desktopMinWidth`: the branch switcher's 280). */
  minWidth?: number;
  /** The most it is wide, border included (the host filter's 400 or its anchor's). */
  maxWidth?: number;
  /** Its fixed width, border included. */
  width?: number;
  /** Each row's test id, by value (an option's own `testID` comes first). */
  optionTestID?: (value: string) => string;
  /** The empty line's test id (default `combobox-empty-text`). */
  emptyTestID?: string;
  /** The popup content's test id. */
  testID?: string;
  /** The rows' scroll view (a compact sheet's reachability check scrolls it directly). */
  scrollRef?: (node: ScrollRef | undefined) => void;
}

/**
 * A combobox anchored to a trigger, on desktop: `surface0` popup with a 1 pt `border`, radius 8,
 * shadow md, max height 400; a search row (16 pt muted glyph, `base` input 12 pt above and below, focused on
 * open); rows with a 16 pt leading slot, the label and its description, and the check on the chosen one.
 * Up and Down move the highlight (wrapping; Page Up and Down by a page), the pointer moves the same one, Return
 * chooses it, Escape and a press outside close; while open the trigger's tooltips stay hidden. In the compact layout (phones) the trigger opens the anchorless picker's
 * sheet instead, resting at 60 % and 90 % of the window, its
 * search left unfocused and the keyboard dismissed as it opens.
 */
export function ComboboxPopover(props: ComboboxPopoverProps) {
  const ownOpen = signal(false);
  const open = () => props.open ?? ownOpen();
  const setOpen = (next: boolean) => {
    ownOpen.set(next);
    props.onOpenChange?.(next);
  };
  // A phone's keyboard would cover the sheet; a wide popup keeps focus in its search.
  dismissKeyboardOnOpen(open, isCompact);
  const motion = () => popupAnimationProps(props.animation ?? "none");
  const footer = computed(() => {
    const content = props.footer;
    return content ? <View class="border-t border-border">{content}</View> : undefined;
  });
  const choose = (value: string) => {
    props.onSelect(value);
    setOpen(false);
  };
  const hasAnchor = untracked(() => props.anchor !== undefined);
  if (!hasAnchor && untracked(() => props.trigger === undefined)) return <PickerSheet />;
  // Give If a component branch. A lazy else expression can track the popup's own visibility
  // in a keyed row and build a new popup every time the old one becomes visible.
  const WidePicker = hasAnchor ? AnchoredPicker : TriggeredPicker;
  return (
    <If when={isCompact()} else={<WidePicker />}>
      <If when={!hasAnchor} else={props.trigger}>
        {/* The trigger keeps its popover's press, keys and state for screen readers; its opening opens the sheet. */}
        <BasePopover
          trigger={<HideTooltipsWhile when={open()}>{props.trigger}</HideTooltipsWhile>}
          open={false}
          onOpenChange={(e) => {
            if (e.open) setOpen(true);
          }}
        >
          <View />
        </BasePopover>
      </If>
      <PickerSheet />
    </If>
  );

  // The sheet and dialog layer (`ComboboxSheet`): the anchorless picker, and any picker in the compact layout.
  function PickerSheet() {
    // The query lives with the dialog's header search; it starts empty on each opening.
    const query = signal("");
    effect(() => {
      if (open()) untracked(() => query.set(""));
    });
    return (
      <Dialog
        open={open()}
        onClose={() => setOpen(false)}
        title={props.title ?? "Select"}
        maxWidth={props.dialogWidth}
        scroll={false}
        flush
        footerFlush
        snapPoints={COMBOBOX_SHEET_SNAP_POINTS}
        footer={footer()}
        testID={props.testID}
        search={
          props.searchable !== false ? (
            <SearchInput
              variant="sheet"
              value={query()}
              onChange={(e) => query.set(e.value)}
              onEscape={() => setOpen(false)}
              placeholder={props.searchPlaceholder ?? "Search..."}
              accessibilityLabel={props.searchAccessibilityLabel ?? props.searchPlaceholder ?? "Search..."}
              autoFocus={!isCompact()}
              testID={props.searchTestID}
            />
          ) : undefined
        }
      >
        <ComboboxDialogList {...props} choose={choose} query={query} fill={isCompact()} />
      </Dialog>
    );
  }

  function AnchoredPicker() {
    return (
      <>
        {props.trigger}
        <AnchoredPopup
          anchor={props.anchor!}
          open={open()}
          onOpenChange={setOpen}
          placement={props.placement ?? "bottom"}
          align={props.align ?? "start"}
          offset={props.offset ?? 4}
          margin={props.margin ?? 8}
          flip={props.flip}
          animation={props.animation}
          maxSize={400}
          popupClass={LIST_POPUP_CLASS}
          popupStyle={[
            props.minWidth ? { minWidth: props.minWidth } : undefined,
            props.maxWidth ? { maxWidth: props.maxWidth } : undefined,
            props.width ? { width: props.width } : undefined,
          ]}
        >
          <ComboboxList {...props} choose={choose} />
        </AnchoredPopup>
      </>
    );
  }

  function TriggeredPicker() {
    return (
      <BasePopover
        trigger={<HideTooltipsWhile when={open()}>{props.trigger}</HideTooltipsWhile>}
        open={open()}
        onOpenChange={(e) => setOpen(e.open)}
        placement={props.placement ?? "bottom"}
        align={props.align ?? "start"}
        offset={props.offset ?? 4}
        margin={props.margin ?? 8}
        popupClass={LIST_POPUP_CLASS}
        popupStartingClass={motion().starting}
        popupEndingClass={motion().ending}
        popupStyle={[
          motion().style,
          props.minWidth ? { minWidth: props.minWidth } : undefined,
          props.maxWidth ? { maxWidth: props.maxWidth } : undefined,
          props.width ? { width: props.width } : undefined,
        ]}
      >
        <ComboboxList {...props} choose={choose} />
      </BasePopover>
    );
  }
}

/** The compact picker sheet's snap points. */
export const COMBOBOX_SHEET_SNAP_POINTS: SnapPoint[] = ["60%", "90%"];

/** A row's content: the label, its description and glyph, the check, the trailing slot (and the room a trailing action floats over). */
function OptionRow(props: { option: ComboboxOption }) {
  const option = () => props.option;
  return (
    <ListRow
      label={option().label}
      description={option().description}
      descriptionBelow={option().descriptionBelow}
      icon={option().icon}
      leading={option().leading}
      trailing={
        <If when={option().trailingAction} else={option().trailing}>
          {option().trailing}
          <View class="w-3.5" />
        </If>
      }
    />
  );
}

/** The line shown while no row is (`emptyText`; `""` shows nothing). */
function EmptyLine(props: ComboboxPopoverProps) {
  return (
    <If when={(props.emptyText ?? "No options match your search.") !== ""}>
      <UiText size="base" color="foreground-muted" class="px-3 py-2" testID={props.emptyTestID ?? "combobox-empty-text"}>
        {props.emptyText ?? "No options match your search."}
      </UiText>
    </If>
  );
}

/**
 * The popup's content, made on each opening (the popover and the anchored popup): NSH's `Command` over the app's
 * ranked options (`filterable` off), so the pointer moves the one highlight with the keys. Up, Down, Page Up and
 * Page Down move it, Return or a press chooses; only the rows in view are made.
 */
function ComboboxList(props: ComboboxPopoverProps & { choose: (value: string) => void }) {
  // Read once: each read of a JSX prop builds it again.
  const footer = computed(() => props.footer);
  const query = signal("");
  let command: CommandRef | undefined;
  const items = computed(() =>
    rankComboboxOptions(props.options, query()).map((option) => ({
      id: option.value,
      label: option.label,
      checked: option.value === props.value,
      disabled: option.disabled,
    })),
  );
  // What each row draws, read inside the row: Command makes a row once and keeps it while its option changes.
  const byValue = computed(() => new Map(props.options.map((option) => [option.value, option])));
  // Command makes only the rows in view, so the popup cannot size to its widest row: the longest one is drawn
  // here, unseen and without height, for the popup's width.
  const widest = computed(() =>
    props.options.reduce<ComboboxOption | undefined>((best, option) => (best && rowText(best) >= rowText(option) ? best : option), undefined),
  );
  const view = (
    <View class="min-h-0 shrink" testID={props.testID}>
      <If when={widest()}>
        {(option) => (
          <View class="pointer-events-none h-0 overflow-hidden" importantForAccessibility="no-hide-descendants">
            <View class="px-3 py-2">
              <OptionRow option={option()} />
            </View>
          </View>
        )}
      </If>
      <Command
        class="min-h-0 shrink"
        ref={(ref) => (command = ref)}
        items={items()}
        filterable={false}
        searchable={props.searchable !== false}
        autoFocus
        query={query()}
        onQueryChange={(e) => query.set(e.query)}
        onSelect={(e) => props.choose(e.id)}
        placeholder={props.searchPlaceholder ?? "Search..."}
        searchAccessibilityLabel={props.searchAccessibilityLabel ?? props.searchPlaceholder ?? "Search..."}
        searchBarClass={cx(COMBOBOX_SEARCH_ROW_CLASS, "min-h-[43px]")}
        searchClass={cx(bareInputClass(), "min-w-0 flex-1 py-3")}
        searchPrefix={<Icon name="search" size={16} color="foreground-muted" />}
        listClass="min-h-0 shrink py-1"
        itemClass={cx(COMBOBOX_ITEM_CLASS, props.touchRows && "mx-1 mb-1")}
        empty={<EmptyLine {...props} />}
        footer={footer() ? <View class="border-t border-border">{footer()}</View> : undefined}
        renderItem={(entry) => (
          <If when={byValue().get(entry.id)}>
            {(option) => (
              <View
                class={cx("relative justify-center", props.touchRows ? layoutClass("min-h", density.rowHeight) : "min-h-9")}
                testID={option().testID ?? props.optionTestID?.(option().value)}
              >
                <View class="px-3 py-2">
                  <OptionRow option={option()} />
                </View>
                <If when={option().trailingAction}>
                  <View class="absolute top-0 right-0 bottom-0 w-[34px]">{option().trailingAction}</View>
                </If>
              </View>
            )}
          </If>
        )}
      />
    </View>
  );
  // A new query highlights the first row and an empty one the chosen row (which is also where it opens); Command
  // keeps its scroll offset, so the row is brought into view. Both wait for Command to take its new items. With no
  // search field the keys need the command itself focused. Options that update leave the highlight to Command, which
  // keeps it on its row; only the first ones to arrive place it.
  const filled = computed(() => items().length > 0);
  const value = computed(() => props.value);
  effect(() => {
    const searching = query().trim() !== "";
    const chosen = value();
    const list = filled() ? untracked(items) : [];
    const target = !searching && list.some((item) => item.checked) ? chosen : list[0]?.id;
    setTimeout(() => {
      if (props.searchable === false) command?.focus();
      if (target != null) command?.highlight(target);
    }, 0);
  });
  return view;
}

/** What a row's width follows: its label and description. */
const rowText = (option: ComboboxOption) => option.label.length + (option.description?.length ?? 0);

/**
 * The dialog's rows (the anchorless picker, and any picker in the compact layout), made on each opening: the
 * header holds the search (`query`), the rows sit 8 pt in, 4 above and 32 below. `fill`: the compact sheet, whose
 * rows take the height that shows. The highlight and its keys are the app's here, since Command's search field
 * cannot sit in a dialog's header.
 */
function ComboboxDialogList(props: ComboboxPopoverProps & { choose: (value: string) => void; query: () => string; fill?: boolean }) {
  const hiddenBottom = useSheetHiddenBottom();
  const visible = () => rankComboboxOptions(props.options, props.query());
  const active = signal(untracked(() => initialComboboxIndex(visible(), "", props.value, props.highlightFirst !== false)));
  // The header's search: a new query starts the highlight over at the top.
  effect(() => {
    const q = props.query();
    untracked(() => {
      active.set(initialComboboxIndex(visible(), q, props.value, props.highlightFirst !== false));
      scroll?.scrollTo({ y: 0, animated: false });
    });
  });
  // The rows' views by value: the highlighted one is revealed as the arrows move it (the nearest edge, no animation).
  const rowViews = new Map<string, ViewRef>();
  let scroll: ScrollRef | undefined;

  const move = (key: "down" | "up") => {
    const next = nextComboboxIndex(active(), visible().length, key);
    active.set(next);
    const value = visible()[next]?.value;
    if (value !== undefined) rowViews.get(value)?.reveal({ vertical: "nearest", animated: false });
  };
  const chooseActive = () => {
    const list = visible();
    const option = list[active() >= 0 && active() < list.length ? active() : 0];
    if (option && !option.disabled) props.choose(option.value);
  };

  // The source claims Up, Down and Return while it is open, over the focused search field.
  keymap.bind({ down: () => move("down"), up: () => move("up") }, { when: "always", overFocused: true });
  effect(() => {
    // Return passes to the field and the app while no row shows.
    if (visible().length === 0) return;
    return keymap.bind("enter", chooseActive, { when: "always", overFocused: true });
  });

  return (
    <View class={cx("min-h-0 shrink", props.fill && "flex-1")}>
      <Scroll
        ref={(node) => {
          scroll = node;
          props.scrollRef?.(node);
        }}
        keyboardShouldPersistTaps="handled"
        class="min-h-0 shrink"
        contentClass="px-2 pt-1"
        contentStyle={{ paddingBottom: 32 + hiddenBottom() }}
      >
        <If when={visible().length > 0} else={<EmptyLine {...props} />}>
          <Each of={visible()} key={(option) => option.value}>
            {(item, index) => {
              const option = () => item();
              return (
                <View
                  ref={(node) => {
                    if (node) rowViews.set(option().value, node);
                  }}
                  class={option().trailingAction ? "relative" : undefined}
                >
                  <Pressable
                    class={cx(props.touchRows ? COMBOBOX_TOUCH_ROW_CLASS : COMBOBOX_ROW_CLASS, ROW_HIGHLIGHT[active() === index() ? "on" : "off"])}
                    focusRing="inside"
                    selected={option().value === props.value}
                    disabled={option().disabled}
                    accessibilityLabel={option().label}
                    testID={option().testID ?? props.optionTestID?.(option().value)}
                    onPress={() => props.choose(option().value)}
                  >
                    <OptionRow option={option()} />
                  </Pressable>
                  <If when={option().trailingAction}>
                    <View class="absolute top-0 right-0 bottom-0 w-[34px]">{option().trailingAction}</View>
                  </If>
                </View>
              );
            }}
          </Each>
        </If>
      </Scroll>
    </View>
  );
}
