// Touch and pointer sizing. The platform facts come from the shell's contract
// (src/app/platform/form-factor.ts, a leaf module: importing it makes no cycle); nothing here re-derives them.
import { isCompact, touchPrimaryPointer as DEVICE_HAS_TOUCH_PRIMARY_POINTER } from "../../app/platform/form-factor";
import { ICON_SIZE } from "../icons/Icon";
import { radiusClass, type RadiusName } from "../design/radius";

/**
 * Every size comes in a touch value and a pointer value. Touch values follow Apple's Human Interface Guidelines
 * for iOS and iPadOS: a 44 pt default control and hit region, nothing smaller than its 28 pt minimum. Pointer
 * values sit one step down the same button ladder.
 */
export type ControlSizing = "touch" | "pointer";

export interface ControlSizingFacts {
  /** The layout is below the `md` breakpoint (`isCompact()`). */
  compactLayout: boolean;
  /** Touch is the device's primary input (`touchPrimaryPointer`). */
  touchPrimaryPointer: boolean;
}

/**
 * The one sizing gate: touch-sized in the compact layout or where touch is the primary input, pointer-sized
 * otherwise. An iPad keeps touch sizing with a trackpad attached; the Mac is pointer-sized (its window is never
 * narrower than 600 pt, so never compact).
 */
export function resolveControlSizing(facts: ControlSizingFacts): ControlSizing {
  if (facts.compactLayout || facts.touchPrimaryPointer) return "touch";
  return "pointer";
}

/** The sizing on this device for a layout, for code that sizes outside a class string. */
export function controlSizingForLayout(compactLayout: boolean): ControlSizing {
  return resolveControlSizing({ compactLayout, touchPrimaryPointer: DEVICE_HAS_TOUCH_PRIMARY_POINTER });
}

/** The sizing now: touch on iOS and Android and in the compact layout, pointer otherwise. Reactive (window width). */
export function controlSizing(): ControlSizing {
  return controlSizingForLayout(isCompact());
}

/** A Unistyles breakpoint value: one number in the compact layout (`xs`), another from `md` (600 pt) up. */
export type LayoutValue = { xs: number; md: number };

/** A size in its two sizings. */
export type SizingValue = Record<ControlSizing, number>;

/**
 * A size as a breakpoint value. The compact layout always takes the touch value; from
 * `md` up the device decides. Turn it into classes with `layoutClass` or read it with `layoutValue`.
 */
export function bySizing(sizes: SizingValue, touchPrimaryPointer: boolean = DEVICE_HAS_TOUCH_PRIMARY_POINTER): LayoutValue {
  return {
    xs: sizes[resolveControlSizing({ compactLayout: true, touchPrimaryPointer })],
    md: sizes[resolveControlSizing({ compactLayout: false, touchPrimaryPointer })],
  };
}

/** The smallest touch target, and the size of every touch-sized icon button, row and bar. */
export const TOUCH_TARGET = 44;
/** The Mac's press floor: a pointer control's press area is 28 pt (the visual may be smaller; the press area is padded). */
export const POINTER_TARGET = 28;

/**
 * The press slop on one side that takes a frame of `frame` points to the touch target (goodie 04B). Only into space
 * no other pressable occupies: callers keep the sides whose neighbours are too close at zero (the sidebar's middle
 * nav rows and footer icons). The compact layout only, so the Mac and the iPad keep their press areas (`undefined`).
 * Reactive.
 */
export function touchFloorSlop(frame: number): number | undefined {
  if (!isCompact()) return undefined;
  return Math.max(0, (TOUCH_TARGET - frame) / 2);
}

/**
 * A breakpoint value as Tailwind classes, the contract's `{ xs: a, md: b }` → `"<a> md:<b>"`: `utility` is the
 * class's prefix (`h`, `w`, `size`, `min-h`, `px`, `gap`, `ml`, `rounded`, …) and each value an arbitrary length
 * in points. `layoutClass("h", { xs: 44, md: 26 })` is `"h-[44px] md:h-[26px]"`; equal values give one class. The
 * breakpoint applies natively as the window resizes (`nsh.json` `tailwind.breakpoints.md` is 600).
 */
export function layoutClass(utility: string, value: LayoutValue): string {
  const compact = `${utility}-[${value.xs}px]`;
  if (value.xs === value.md) return compact;
  return `${compact} md:${utility}-[${value.md}px]`;
}

/** `layoutClass(utility, bySizing(sizes))`: a size's classes on this device. */
export function sizingClass(utility: string, sizes: SizingValue): string {
  return layoutClass(utility, bySizing(sizes));
}

/** A radius in its two sizings as classes: `rounded-(--radius-container) md:rounded-(--radius-control)`, one class when both are the same. */
export function sizingRadius(names: Record<ControlSizing, RadiusName>, touchPrimaryPointer: boolean = DEVICE_HAS_TOUCH_PRIMARY_POINTER): string {
  const xs = names[resolveControlSizing({ compactLayout: true, touchPrimaryPointer })];
  const md = names[resolveControlSizing({ compactLayout: false, touchPrimaryPointer })];
  return xs === md ? radiusClass(xs) : `${radiusClass(xs)} md:${radiusClass(md)}`;
}

/** A breakpoint value for a prop or a style (an icon's size), as `resolveDensity` reads it. Reactive. */
export function layoutValue(value: LayoutValue): number {
  return isCompact() ? value.xs : value.md;
}

/** A size's value in the current sizing (`sizes[controlSizing()]`). Reactive. */
export function sizedValue(sizes: SizingValue): number {
  return sizes[controlSizing()];
}

// ---------------------------------------------------------------------------------------------------------------
// Control geometry: the sizes that depend on the sizing.
// ---------------------------------------------------------------------------------------------------------------

const TIGHT_CONTROL_HEIGHT = 28;

/**
 * Square icon-only buttons. Touch-sized, every icon button is one touch target; pointer-sized, `large` header
 * buttons are larger than `small` toolbar buttons, and `overlay` controls over a full-window image (the lightbox
 * and Files image preview toolbar) take the largest step.
 */
export const ICON_BUTTON_SIZING: Record<"large" | "small" | "overlay", SizingValue> = {
  large: { touch: TOUCH_TARGET, pointer: TIGHT_CONTROL_HEIGHT },
  small: { touch: TOUCH_TARGET, pointer: 20 },
  overlay: { touch: TOUCH_TARGET, pointer: 40 },
};

/** The image viewer toolbar's spacing (ZoomableImage): the gap between its overlay controls, and its inset from the viewport edge. */
export const OVERLAY_TOOLBAR_GAPS: SizingValue = { touch: 4, pointer: 12 };
export const OVERLAY_TOOLBAR_INSET: SizingValue = { touch: 8, pointer: 16 };

/** The height of a dense toolbar row, such as the composer's. Touch-sized it is one touch target. */
export const TOOLBAR_CONTROL_SIZES: SizingValue = { touch: TOUCH_TARGET, pointer: TIGHT_CONTROL_HEIGHT };
export const TOOLBAR_CONTROL_HEIGHT: LayoutValue = bySizing(TOOLBAR_CONTROL_SIZES);

/** The disc of a filled toolbar control (Send, Create) and the frame of the other toolbar controls (Attach has its own table): 32 touch, 28 pointer. */
export const TOOLBAR_DISC_SIZES: SizingValue = { touch: 32, pointer: TOOLBAR_CONTROL_SIZES.pointer };

/** The space between adjacent toolbar controls; touch-sized there is none (the rounded highlights touch). */
export const TOOLBAR_CONTROL_GAPS: SizingValue = { touch: 0, pointer: 4 };

/** A labelled toolbar control's padding on each side of its content. */
export const TOOLBAR_LABEL_PADDING = 8;

/** Glyph sizes: touch glyphs sit beside iOS's 17 pt body text, so each step is larger. */
export type IconSizeStep = keyof typeof ICON_SIZE;
export const TOUCH_ICON_SIZE: Record<IconSizeStep, number> = { xs: 14, sm: 18, md: 20, lg: 24 };

/** A glyph step in both sizings. */
export function iconSizeFor(size: IconSizeStep): SizingValue {
  return { touch: TOUCH_ICON_SIZE[size], pointer: ICON_SIZE[size] };
}

/** The app's stroke, the mockup's 1.7 (`ICON_STROKE_WIDTH`). */
const ICON_STROKE_WIDTH = 1.7;

/**
 * The composer toolbar's label size token: the in-session picker labels (`picker`, 14 pt) or the New session
 * screen's picker labels at the composer input's `content` size (15.5 pt pointer). Touch always keeps `picker`.
 */
export type ToolbarLabelSize = "picker" | "content";

/** `icon`: an icon-only control's glyph rests at `foreground`; `label`: a glyph beside a label rests muted. */
export type ToolbarGlyphTone = "foreground" | "muted";

export interface ToolbarGlyph {
  size: number;
  strokeWidth: number;
  /** The tone at rest; a hovering pointer brightens it to `foreground`. */
  tone: ToolbarGlyphTone;
}

export interface ToolbarGlyphs {
  icon: ToolbarGlyph;
  label: ToolbarGlyph;
}

/** Pointer-sized: 15 pt toolbar glyphs beside the 14 pt in-session picker label. */
const POINTER_TOOLBAR_GLYPH: ToolbarGlyph = { size: 15, strokeWidth: ICON_STROKE_WIDTH, tone: "muted" };
/** Pointer-sized on the New session screen: 17 pt glyphs beside the 15.5 pt content-size picker label. */
const POINTER_CONTENT_TOOLBAR_GLYPH: ToolbarGlyph = { size: 17, strokeWidth: ICON_STROKE_WIDTH, tone: "muted" };

const TOUCH_TOOLBAR_GLYPHS: ToolbarGlyphs = {
  icon: { size: TOUCH_ICON_SIZE.md, strokeWidth: ICON_STROKE_WIDTH, tone: "foreground" },
  // The phone mockup's picker glyph (`.pbox .pk .i`), smaller than an icon-only control's.
  label: { size: ICON_SIZE.md, strokeWidth: ICON_STROKE_WIDTH, tone: "muted" },
};
const POINTER_TOOLBAR_GLYPHS: Record<ToolbarLabelSize, ToolbarGlyphs> = {
  picker: { icon: POINTER_TOOLBAR_GLYPH, label: POINTER_TOOLBAR_GLYPH },
  content: { icon: POINTER_CONTENT_TOOLBAR_GLYPH, label: POINTER_CONTENT_TOOLBAR_GLYPH },
};

/** The glyphs a toolbar control paints in a sizing; touch always takes the touch table. */
export function toolbarGlyphsFor(sizing: ControlSizing, labelSize: ToolbarLabelSize = "picker"): ToolbarGlyphs {
  return sizing === "touch" ? TOUCH_TOOLBAR_GLYPHS : POINTER_TOOLBAR_GLYPHS[labelSize];
}

/**
 * The dropdown caret after a picker's value: 13 pt pointer-sized beside the 14 pt picker label, 14 pt with the
 * content-size New session label, 12 pt touch-sized.
 */
export const TOOLBAR_CARET_SIZES: Record<ToolbarLabelSize, SizingValue> = {
  picker: { touch: 12, pointer: 13 },
  content: { touch: 12, pointer: 14 },
};

/** The context ring in a toolbar row: 16 pt pointer-sized and 12 touch-sized at a 1.75 pt stroke, smaller than the
 * 28/32 pt discs it sits among; the press frame and its slop are unchanged. */
export interface ToolbarRing {
  size: number;
  strokeWidth: number;
}

export const TOOLBAR_RINGS: Record<ControlSizing, ToolbarRing> = {
  touch: { size: 12, strokeWidth: 1.75 },
  pointer: { size: 16, strokeWidth: 1.75 },
};

/** The glyph inside a filled toolbar disc (Send's arrow, Create's corner arrow): 16 touch, 16 pointer. */
export const TOOLBAR_DISC_GLYPH_SIZES: SizingValue = { touch: 16, pointer: ICON_SIZE.md };

/**
 * Attach's round + disc and its glyph: two steps below the 32/28 discs around it, 26/12 touch and 24/12 pointer.
 * The frame shrinks with the disc; Attach's hit slop and gap (geometry.ts) keep its press target at 44 / 28.
 */
export const TOOLBAR_ATTACH_SIZES: SizingValue = { touch: 26, pointer: 24 };
export const TOOLBAR_ATTACH_GLYPH_SIZES: SizingValue = { touch: 12, pointer: 12 };
/**
 * Attach on the New session screen's content-size pointer toolbar: scaled with its 15.5 pt labels (27 / 13 from the
 * 24 / 12 in-session picker toolbar); its hit slop keeps the 28 pt press target.
 */
export const TOOLBAR_CONTENT_ATTACH_SIZES = { disc: 27, glyph: 13 } as const;

/**
 * Stop (Ink & Signal): a 30 pt rounded square pointer-sized and a 32 pt disc touch-sized, each inside the toolbar row (28 /
 * 44 pt), so the composer keeps its height when Stop replaces the toolbar's other controls. Send keeps `TOOLBAR_DISC_SIZES`.
 */
export const TOOLBAR_STOP_SIZES: SizingValue = { touch: 32, pointer: 30 };
/** The filled square inside Stop: 15 touch, the `sm` 14 pointer. */
export const TOOLBAR_STOP_GLYPH_SIZES: SizingValue = { touch: 15, pointer: ICON_SIZE.sm };

/**
 * The sidebar's Usage pin (the quota indicator): 32 pt tall (from 36), with a 12 pt mark (from 14), a 3.5 pt meter
 * bar (from 4) resting on the line's bottom instead of centred, an 8 pt inline gap and 10 x 6 padding (its radius is `legacy-9`).
 * The same in both sizings; the touch hit slop (`verticalHitSlop`) and the footer rows' 6 pt margins keep the 44 pt
 * press area while the pin takes 4 pt less height.
 */
export const USAGE_PIN = {
  height: 32,
  paddingX: 10,
  paddingY: 6,
  gap: 8,
  mark: ICON_SIZE.xs,
  barHeight: 3.5,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Density
// ---------------------------------------------------------------------------------------------------------------

/**
 * Density sizes for surfaces that opt into touch sizing: rows and icons take their touch sizes where controls
 * do and their pointer sizes elsewhere.
 */
export const density = {
  /** A list row such as a sidebar entry. */
  rowHeight: bySizing({ touch: TOUCH_TARGET, pointer: 36 }),
  /** A row in a tight group (the sidebar's navigation rows, a menu row). Touch-sized it is a full row. */
  tightRowHeight: bySizing({ touch: TOUCH_TARGET, pointer: 28 }),
  /** A square icon-only button that sits in a row or toolbar. */
  iconButton: TOOLBAR_CONTROL_HEIGHT,
  /** The space between two blocks of rich text: reading rhythm, not a touch target, so it follows the layout alone. */
  blockGap: { xs: 12, md: 16 } as LayoutValue,
};

/** The width or height of a slot that holds an icon of `size`. */
export function densityIconBox(size: IconSizeStep): LayoutValue {
  return bySizing(iconSizeFor(size));
}

/** An icon's size at its density. Reactive. */
export function densityIconSize(size: IconSizeStep): number {
  return layoutValue(densityIconBox(size));
}

/** A menu row is a tight row: touch-sized wherever controls are. */
export const MENU_ITEM_HEIGHT: LayoutValue = density.tightRowHeight;

/**
 * A bar of icon buttons (the tab rail and pane toolbars under the header; the header rows themselves are the app's
 * `HEADER_INNER_HEIGHT`): one touch target tall in both sizings, the mockup's 44 pt `.hd`.
 */
export const BAR_HEIGHT = TOUCH_TARGET;