import type { JSX, StyleProp, ViewStyle } from "nsh";
import { platform, safeArea, View } from "nsh";
import {
  ContextMenu as BaseContextMenu,
  Menu as BaseMenu,
  MenuItem as BaseMenuItem,
  MenuSeparator as BaseMenuSeparator,
  Submenu as BaseSubmenu,
} from "nsh/base";
import { Icon, type IconName } from "../icons/Icon";
import { MOTION } from "../motion";
import { type ColorToken, UiText } from "../text";
import { Kbd } from "./kbd";
import { cx } from "./shared";
import { Spinner } from "./spinner";
import { HideTooltipsWhile, popupOpenState } from "./tooltip";
import { isNative } from "../../app/platform/form-factor";
import { SHEET_BACKDROP_CLASS, SHEET_GRABBER_CLASS, SHEET_SURFACE_CLASS } from "../mobile/bottom-sheet";
import { dismissKeyboardOnOpen } from "../mobile/keyboard";
import { layoutClass, MENU_ITEM_HEIGHT } from "../mobile/sizing";
import { menuPresentation, menuPresentsAsPopup, type MenuCompactMode, pickerSheetMaxHeight, SHEET_GRABBER_LABEL } from "../mobile/presentation";

/**
 * The menu surface: `surface1`, 1 px `border` (the faint line), radius 8, shadow md,
 * min width 180; the page has 4 pt above and below (`MenuPage`). Opens with opacity 0 → 1 and scale
 * 0.97 → 1 over 150 ms, linear; gone at once on close.
 */
export const MENU_POPUP_CLASS =
  "min-w-[180px] bg-surface1 border border-border rounded-(--radius-legacy-8) shadow-md overflow-hidden py-1 transition duration-150 ease-linear";
export const MENU_STARTING_CLASS = "opacity-0 scale-[0.97]";

/**
 * `popupClass` for the presentation that shows: the popup's surface, or the sheet's (a compact window, below 600 pt:
 * `MenuSheetSurface`), `SHEET_SURFACE_CLASS`: `surface0`, 28 pt top corners over the 0.52 black
 * backdrop, gorhom's handle above the items, as tall as its items up to 80 % of the window, the safe area's bottom
 * inset plus 4 under them. Reactive (the window's width).
 */
export function menuPopupClass(compactMode: MenuCompactMode): string {
  return menuPresentsAsPopup(compactMode) ? MENU_POPUP_CLASS : SHEET_SURFACE_CLASS;
}

/** `popupStyle` for the presentation that shows: the popup's own, or the sheet's cap. Reactive (the window's width). */
export function menuPopupStyle(popupStyle: StyleProp<ViewStyle>, compactMode: MenuCompactMode): StyleProp<ViewStyle> {
  return menuPresentsAsPopup(compactMode) ? popupStyle : { maxHeight: pickerSheetMaxHeight() };
}

/** The backdrop behind the menu's sheet. */
export const MENU_BACKDROP_CLASS = SHEET_BACKDROP_CLASS;

/**
 * A row: min 28 (44 touch-sized: `MENU_ITEM_HEIGHT`, the label centred in it), gap 8, inset 4 from the surface,
 * padding 8×4, 1 px transparent border, radius 6; `surface2` hovered, pressed or highlighted (keys); half opacity
 * disabled.
 */
export const MENU_ITEM_CLASS =
  `group ${layoutClass("min-h", MENU_ITEM_HEIGHT)} flex-row items-center gap-2 mx-1` +
  " px-2 py-1 border border-transparent rounded-(--radius-small) " +
  "hover:bg-surface2 active:bg-surface2 focus:bg-surface2 aria-expanded:bg-surface2 disabled:opacity-50";

export interface MenuProps {
  trigger: JSX.Element;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The user tried to close it without choosing (Escape or back, a press outside or on the backdrop). */
  onCancel?: () => void;
  /**
   * A press outside closes it (default true); with false a secondary click on another trigger opens that menu in one
   * click, and any other outside press still closes it (NSH reports that press to onCancel).
   */
  closeOnPressOutside?: boolean;
  placement?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** Gap to the trigger (default 4). */
  offset?: number;
  /** Min width (default 180). */
  minWidth?: number;
  /** A fixed width, border included. */
  width?: number;
  /**
   * The most it is wide, border included (Open in editor's 176). Item
   * labels past it end in "…" (one line), their leading and trailing slots stay whole.
   */
  maxWidth?: number;
  /**
   * The popup's max height, border included (History's folder
   * filter 360). The items scroll inside it, the keys bring the one they reach into view. Without it the popup
   * is as tall as its items, never taller than the room.
   */
  maxHeight?: number;
  /**
   * How the menu presents in a compact window: an anchored popover (default) or a bottom sheet
   * (`compactMode="sheet"`).
   */
  compactMode?: MenuCompactMode;
  /** The trigger's host view (`nsh/base` puts `testID` there, not on the popup). */
  testID?: string;
  /**
   * The title of its sheet (a compact window, below 600 pt), above the
   * items, scrolling with them; the popup has none. Its row's test id is `<testID>-title`.
   */
  sheetTitle?: string;
  /** The open popup's items (`*-content`): a view around them. */
  contentTestID?: string;
  children?: JSX.Element;
}

/** A dropdown menu. Items: `MenuItem`, `MenuSeparator`, `Submenu`, `MenuLabel`. */
export function Menu(props: MenuProps) {
  const state = popupOpenState(() => props.open);
  // With closeOnPressOutside false NSH leaves a press outside to the app: it reports it to onCancel without closing,
   // so the menu is controlled here and onCancel closes it (a secondary click on another menu still opens that one).
  const controlledOpen = () => (props.open === undefined && props.closeOnPressOutside === false ? state.open() : props.open);
  const compactMode = () => props.compactMode ?? "popover";
  // An opening menu takes the software keyboard down (no keyboard to dismiss on the desktops).
  dismissKeyboardOnOpen(state.open, () => isNative);
  return (
    <BaseMenu
      trigger={<HideTooltipsWhile when={state.open()}>{props.trigger}</HideTooltipsWhile>}
      open={controlledOpen()}
      closeOnPressOutside={props.closeOnPressOutside}
      onOpenChange={(e) => {
        state.heard(e.open);
        props.onOpenChange?.(e.open);
      }}
      onCancel={() => {
        state.heard(false);
        props.onCancel?.();
      }}
      onClose={() => state.heard(false)}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={props.offset ?? 4}
      margin={8}
      popupClass={menuPopupClass(compactMode())}
      popupStyle={menuPopupStyle([
        { transitionDuration: MOTION.menuOpen },
        props.minWidth ? { minWidth: props.minWidth } : undefined,
        props.width ? { width: props.width } : undefined,
        props.maxWidth ? { maxWidth: props.maxWidth } : undefined,
        props.maxHeight ? { maxHeight: props.maxHeight } : undefined,
      ], compactMode())}
      backdropClass={MENU_BACKDROP_CLASS}
      presentation={menuPresentation(compactMode())}
      grabber
      grabberClass={SHEET_GRABBER_CLASS}
      grabberAccessibilityLabel={SHEET_GRABBER_LABEL}
      popupStartingClass={MENU_STARTING_CLASS}
      testID={props.testID}
    >
      {menuContent(props.contentTestID, props.children, { title: props.sheetTitle, titleTestID: props.testID ? `${props.testID}-title` : undefined, compactMode })}
    </BaseMenu>
  );
}

export interface ContextMenuProps {
  /** What it is about: right click / Control-click / Shift+F10 opens the menu. */
  children: JSX.Element;
  /** The menu's items. */
  items: JSX.Element;
  /** The user tried to close it without choosing (Escape or back, a press outside or on the backdrop). */
  onCancel?: () => void;
  /**
   * A press outside closes it (default true); with false a secondary click on another context menu's area opens that
   * menu in one click, and any other outside press still closes it (NSH reports that press to onCancel).
   */
  closeOnPressOutside?: boolean;
  /** A fixed width, border included (240 in the file explorer). */
  width?: number;
  /** No menu: the secondary button and a held finger do nothing (a row with no actions yet). */
  disabled?: boolean;
  /** Open (controlled), as from the keyboard: below the trigger, the focus on its first item. The app closes it in `onOpenChange`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  testID?: string;
  /**
   * The title of its sheet (a compact window, below 600 pt), above the
   * items, scrolling with them; the popup has none. Its row's test id is `<testID>-title`.
   */
  sheetTitle?: string;
  /** The open popup's items: a view around them. */
  contentTestID?: string;
}

/** The items, in a view named `testID` when one is given (a menu popup has no test id of its own). */
export function menuContent(
  testID: string | undefined,
  items: JSX.Element | undefined,
  sheet: { title?: string; titleTestID?: string; compactMode: () => MenuCompactMode },
): JSX.Element {
  const content = testID ? <View testID={testID}>{items}</View> : (items as JSX.Element);
  // The desktops always show the popup.
  if (platform.desktop) return content;
  const asPopup = () => menuPresentsAsPopup(sheet.compactMode());
  return (
    <>
      <If when={!asPopup()}>
        <If when={sheet.title}>{(title) => <MenuSheetHeader title={title()} testID={sheet.titleTestID} />}</If>
      </If>
      {content}
      <If when={!asPopup()}>
        <View style={{ height: safeArea().bottom + 4 }} />
      </If>
    </>
  );
}

/**
 * The title row of a menu's sheet (`MenuSheetHeader`): padding 12 sides, 4 above and 12 below,
 * the title `base` medium.
 */
export function MenuSheetHeader(props: { title: string; testID?: string }) {
  return (
    <View class="flex-row items-center gap-2 px-3 pb-3 pt-1" testID={props.testID}>
      <UiText size="base" weight="medium" numberOfLines={1} class="shrink">
        {props.title}
      </UiText>
    </View>
  );
}

/** A context menu in the menu look. */
export function ContextMenu(props: ContextMenuProps) {
  // Radix shuts a trigger's tooltip on the pointer down that opens its context menu, and it stays shut while the menu
  // is open: a tooltip shown over the menu (a tab's, after 400 ms) would take the first Escape.
  const state = popupOpenState(() => undefined);
  // With closeOnPressOutside false NSH leaves a press outside to the app: it reports it to onCancel without closing,
  // so the menu is controlled here and onCancel closes it (a secondary click on another context menu still opens that one).
  const controlledOpen = () => props.open ?? (props.closeOnPressOutside === false ? state.open() : undefined);
  const compactMode = (): MenuCompactMode => "sheet";
  return (
    <BaseContextMenu
      trigger={<HideTooltipsWhile when={state.open()}>{props.children}</HideTooltipsWhile>}
      open={controlledOpen()}
      disabled={props.disabled}
      closeOnPressOutside={props.closeOnPressOutside}
      onOpenChange={(e) => {
        state.heard(e.open);
        props.onOpenChange?.(e.open);
      }}
      onCancel={() => {
        state.heard(false);
        props.onCancel?.();
      }}
      onClose={() => state.heard(false)}
      margin={8}
      popupClass={menuPopupClass(compactMode())}
      popupStyle={menuPopupStyle([{ transitionDuration: MOTION.menuOpen }, props.width ? { width: props.width } : undefined], compactMode())}
      backdropClass={MENU_BACKDROP_CLASS}
      presentation={menuPresentation(compactMode())}
      grabber
      grabberClass={SHEET_GRABBER_CLASS}
      grabberAccessibilityLabel={SHEET_GRABBER_LABEL}
      popupStartingClass={MENU_STARTING_CLASS}
      testID={props.testID}
    >
      {menuContent(props.contentTestID, props.items, { title: props.sheetTitle, titleTestID: props.testID ? `${props.testID}-title` : undefined, compactMode })}
    </BaseContextMenu>
  );
}

export interface MenuItemProps {
  label: string;
  /** `sm` muted line under the label (margin-top 2). */
  description?: string;
  /** A 16 pt glyph in the leading slot. */
  icon?: IconName;
  /** Leading content in place of `icon`. */
  leading?: JSX.Element;
  /** Trailing content (pushed to the end). */
  trailing?: JSX.Element;
  /** Shortcut keys at the end (`Kbd`). */
  shortcut?: string[];
  /** The chosen value: a muted check at the end, or in a leading check column with `checkColumn`. */
  selected?: boolean;
  /** Keep a 16 pt leading check column so a group of choices stays aligned (`showSelectedCheck`). */
  checkColumn?: boolean;
  /** Destroys something: `destructive` tone and the item's `data-destructive`. */
  destructive?: boolean;
  disabled?: boolean;
  /** A spinner in the leading slot (`isPending`). */
  pending?: boolean;
  /** Choosing it keeps the menu open. */
  keepOpen?: boolean;
  /** Its role (default `menuitemradio` with `checkColumn`, `menuitemcheckbox` with `selected`, else `menuitem`). */
  role?: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  testID?: string;
  onSelect?: () => void;
}

/** A menu row: label `base` at its tight line height (18 at 14.5, 19 at 15), tones, check, leading / trailing slots. */
export function MenuItem(props: MenuItemProps) {
  const color = (): ColorToken => (props.destructive ? "destructive-text" : "foreground");
  return (
    <BaseMenuItem
      class={MENU_ITEM_CLASS}
      disabled={props.disabled}
      destructive={props.destructive}
      checked={props.checkColumn || props.selected !== undefined ? props.selected === true : undefined}
      closeOnSelect={!props.keepOpen}
      role={props.role ?? (props.checkColumn ? "menuitemradio" : undefined)}
      accessibilityLabel={props.label}
      accessibilityDescription={props.description}
      testID={props.testID}
      onSelect={props.onSelect}
    >
      <If when={props.checkColumn}>
        <View class="w-4 items-center justify-center">
          <If when={props.selected}>
            <Icon name="check" size={16} color="foreground" />
          </If>
        </View>
      </If>
      <If when={props.pending || props.leading || props.icon}>
        <View class="w-4 items-center justify-center">
          <If when={props.pending} else={props.leading ?? (props.icon ? <Icon name={props.icon} size={16} color={color()} /> : null)}>
            <Spinner size={16} color="foreground-muted" />
          </If>
        </View>
      </If>
      <View class="min-w-0 shrink">
        <UiText control size="base" leading="tight-base" color={color()} numberOfLines={1}>
          {props.label}
        </UiText>
        <If when={props.description}>
          <UiText size="sm" color="foreground-muted" class="mt-0.5">
            {props.description}
          </UiText>
        </If>
      </View>
      <If when={props.trailing || props.shortcut || (!props.checkColumn && props.selected)}>
        <View class="ml-auto flex-row items-center justify-center gap-2">
          {props.trailing}
          <Kbd keys={props.shortcut} />
          <If when={!props.checkColumn && props.selected}>
            <Icon name="check" size={16} color="foreground-muted" />
          </If>
        </View>
      </If>
    </BaseMenuItem>
  );
}

/** A full-width 1 px `border` rule with 4 pt above and below (`separator`). */
export function MenuSeparator() {
  return <BaseMenuSeparator class="my-1 h-px bg-border" />;
}

/** A non-interactive section label (`sm` muted). */
export function MenuLabel(props: { label: string }) {
  return (
    <View class="mx-1 px-2 pb-1 pt-1.5">
      <UiText size="sm" color="foreground-muted">
        {props.label}
      </UiText>
    </View>
  );
}

export interface SubmenuProps {
  label: string;
  icon?: IconName;
  /** The current value shown before the chevron, `base` muted (`valueText`). */
  value?: string;
  /** A 6 pt `accent` dot before the chevron (`indicator`). */
  indicator?: boolean;
  disabled?: boolean;
  testID?: string;
  children?: JSX.Element;
}

/** A row that cascades a submenu: value text and indicator, a 16 pt muted chevron. */
export function Submenu(props: SubmenuProps) {
  return (
    <BaseSubmenu
      disabled={props.disabled}
      offset={4}
      trigger={
        <View class={MENU_ITEM_CLASS} testID={props.testID} accessibilityLabel={props.value ? `${props.label}, ${props.value}` : props.label}>
          <If when={props.icon}>
            {(icon) => (
              <View class="w-4 items-center justify-center">
                <Icon name={icon()} size={16} />
              </View>
            )}
          </If>
          <UiText control size="base" leading="tight-base" numberOfLines={1} class="min-w-0 shrink">
            {props.label}
          </UiText>
          <View class="ml-auto flex-row items-center gap-1.5">
            <If when={props.value}>
              <UiText size="base" color="foreground-muted" numberOfLines={1} class="shrink">
                {props.value}
              </UiText>
            </If>
            <If when={props.indicator}>
              <View class="size-1.5 rounded-(--radius-round) bg-accent" />
            </If>
            <Icon name="chevron-right" size={16} color="foreground-muted" />
          </View>
        </View>
      }
    >
      {props.children}
    </BaseSubmenu>
  );
}
