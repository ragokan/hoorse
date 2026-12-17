// Shared tree row geometry and the pane content toolbar.
import { View, type Edges, type JSX, type StyleProp, type ViewStyle } from "nsh";
import { isCompact } from "../../../app";
import {
  cx,
  TOUCH_TARGET,
  Icon,
  IconButton,
  iconButtonFrameSize,
  iconButtonGlyphSize,
  Spinner,
  type IconName,
  TOOLTIP_DELAY,
} from "../../../ui";

const TREE_INDENT_PER_LEVEL = 16;
/** SPACING[3]: a depth-0 row's leading padding and the guides' left edge. */
const TREE_LEADING = 12;
export const FOLDER_TREE_ICON_SIZE = 16;
export const FOLDER_TREE_LOADING_ICON_SIZE = 14;
/** FOLDER_PANE_TRAILING_GLYPH_RAIL: SPACING[2]. */
export const FOLDER_PANE_TRAILING_GLYPH_RAIL = 8;
/** `TOUCH_TARGET`: a toolbar is one touch target tall, as tall as the header above it. */
const PANE_TOOLBAR_HEIGHT_CLASS = `h-[${TOUCH_TARGET}px]`;

/** paneContentToolbarIconSize(isCompact): a toolbar glyph, 14 with a pointer, 20 touch-sized. Reactive. */
export function paneContentToolbarIconSize(): number {
  return iconButtonGlyphSize("small", isCompact());
}

/** Left padding for a row in either folder tree. */
export function treeRowPaddingLeft(depth: number): number {
  return TREE_LEADING + depth * TREE_INDENT_PER_LEVEL;
}

/**
 * paneContentToolbarTrailingPadding: a bare glyph's hitbox overhangs its ink, so the row pads by
 * less than the rail; a framed control pads by the full rail.
 */
export function paneContentToolbarTrailingPadding(trailing: "glyph" | "framed"): number {
  if (trailing === "framed") return FOLDER_PANE_TRAILING_GLYPH_RAIL;
  return FOLDER_PANE_TRAILING_GLYPH_RAIL - (iconButtonFrameSize("small", isCompact()) - paneContentToolbarIconSize()) / 2;
}

/**
 * The row's classes: py 6, pr 8, space-between (folderTreeRowStyles.row). Hovered, pressed or
 * selected it takes `surface-sidebar-hover` (folderTreeRowStyles.active): ui `Pressable`'s
 * `highlight="sidebar"`.
 */
export const TREE_ROW_CLASS = "relative flex-row items-center justify-between py-1.5 pr-2";
/** The name: `foreground` at 0.76, 1 while the row is hovered (folderTreeRowStyles.name / nameHovered). */
export const TREE_NAME_CLASS = "text-foreground opacity-[0.76] group-hover:opacity-100";

/**
 * Draw through the whole row so the guides stay connected at different text sizes. The guide is the
 * theme's `treeGuide`, the foreground made translucent so it keeps its weight on the hover fill. They
 * are hidden from assistive technology (`accessibilityElementsHidden`).
 */
export function TreeIndentGuides(props: { depth: number }) {
  return (
    <If when={props.depth > 0}>
      <View accessibilityElementsHidden class="pointer-events-none absolute bottom-0 top-0 flex-row" style={{ left: TREE_LEADING }}>
        {Array.from({ length: props.depth }, () => (
          <View class="items-center" style={{ width: TREE_INDENT_PER_LEVEL }}>
            <View class="w-px flex-1 bg-tree-guide" />
          </View>
        ))}
      </View>
    </If>
  );
}

/** Rotating disclosure chevron for a directory row (points right; rotates down when expanded). */
export function TreeChevron(props: { expanded: boolean }) {
  return (
    <View
      class="shrink-0 items-center justify-center"
      style={{ width: FOLDER_TREE_ICON_SIZE, height: FOLDER_TREE_ICON_SIZE, transform: [{ rotate: props.expanded ? "90deg" : "0deg" }] }}
    >
      <Icon name="chevron-right" size={FOLDER_TREE_ICON_SIZE} color="foreground-muted" />
    </View>
  );
}

export function DirectoryChevronIcon(props: { loading: boolean; expanded: boolean }) {
  return (
    <If when={props.loading} else={<TreeChevron expanded={props.expanded} />}>
      <Spinner size={FOLDER_TREE_LOADING_ICON_SIZE} color="foreground-muted" />
    </If>
  );
}

/**
 * Shared chrome at the boundary between a folder pane's tabs and content: 36 tall (44 touch-sized), `surface0`, a
 * bottom border.
 */
export function PaneContentToolbar(props: { children: JSX.Element; class?: string; style?: StyleProp<ViewStyle>; testID?: string }) {
  return (
    <View class={cx("shrink-0 border-b border-border bg-surface0", PANE_TOOLBAR_HEIGHT_CLASS, props.class)} style={props.style} testID={props.testID}>
      {props.children}
    </View>
  );
}

/** A consistently spaced group of controls within a toolbar (gap 1). */
export function ToolbarControls(props: { children: JSX.Element; class?: string }) {
  return <View class={cx("flex-row items-center gap-px", props.class)}>{props.children}</View>;
}

/**
 * The icon action of pane toolbars: the small icon button chrome (20 frame, 14 glyph; touch-sized in the compact
 * layout and on iOS and Android, `compact`: 44 and 20) with the glyph in `foreground-muted`, `foreground` hovered.
 */
export function ToolbarButton(props: {
  label: string;
  icon: IconName;
  selected?: boolean;
  disabled?: boolean;
  /** Explorer buttons pass 8: presses that land near the frame count. */
  hitSlop?: number | Partial<Edges>;
  /** A frame side in points over the button's own (the phone sheet's 32); pass a `hitSlop` that keeps the press area. */
  frame?: number;
  testID?: string;
  onPress: () => void;
  children?: JSX.Element;
}) {
  return (
    <IconButton
      size="small"
      compact={isCompact()}
      icon={props.icon}
      accessibilityLabel={props.label}
      tooltip={props.label}
      tooltipDelay={TOOLTIP_DELAY.toolbar}
      active={props.selected}
      disabled={props.disabled}
      hitSlop={props.hitSlop}
      style={props.frame === undefined ? undefined : { width: props.frame, height: props.frame }}
      testID={props.testID}
      onPress={props.onPress}
    >
      {props.children}
    </IconButton>
  );
}