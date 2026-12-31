import {
  controlSizing,
  POINTER_TARGET,
  TOOLBAR_ATTACH_GLYPH_SIZES,
  TOOLBAR_ATTACH_SIZES,
  TOOLBAR_CARET_SIZES,
  TOOLBAR_CONTENT_ATTACH_SIZES,
  TOOLBAR_CONTROL_GAPS,
  TOOLBAR_CONTROL_SIZES,
  TOOLBAR_DISC_SIZES,
  TOOLBAR_LABEL_PADDING,
  TOOLBAR_RINGS,
  TOUCH_TARGET,
  touchFloorSlop,
  type ToolbarLabelSize,
  toolbarGlyphsFor,
} from "../../../ui";

export { TOOLBAR_LABEL_PADDING, type ToolbarLabelSize };

/**
 * The composer's padding inside its 1 pt border: the mockup's `.box` (12 over the text, 14 at its side, 8 under the
 * toolbar) less the border, so text and toolbar sit where the mockup's do. The sides are the rails the text and the
 * toolbar's outer controls start at.
 */
export const COMPOSER_PADDING = { top: 11, horizontal: 13, bottom: 7 } as const;
/**
 * Phone compact touch: 10 over the text, 12 at its side, 4 under the 44 pt toolbar row; the row centres its 32 pt
 * discs 6 deeper, so a disc sits 10 from the bottom and right edges.
 */
const TOUCH_PADDING = { top: 10, horizontal: 12, bottom: 4 } as const;
/** Wide touch (iPad/tablet): unchanged from the earlier mockup: 12 over the text, 15 at its side, 5 under the row. */
const WIDE_TOUCH_PADDING = { top: 12, horizontal: 15, bottom: 5 } as const;
/** Gap between the pill row and the composer: 8 (`.chips` margin-bottom), on every width. The dock slot and the stream's docked pending cards keep the same clearance. */
export const COMPOSER_PILL_CLEARANCE = 8;
/** Pointer-sized the toolbar row hangs a flat 4 px into the padding at each end (the mockup's `.tb` margin). */
export const TOOLBAR_OVERHANG = 4;
/** DEFAULT_MAX_INPUT_HEIGHT and MAX_INPUT_VIEWPORT_RATIO. */
export const DEFAULT_MAX_INPUT_HEIGHT = 160;
export const MAX_INPUT_VIEWPORT_RATIO = 0.5;
/** Between a picker's glyph, value and caret: the mockup's 6 (`.pk`). */
export const TOOLBAR_PILL_GAP = 6;

/**
 * The composer's touch context ring: 12 pt at a 1.75 pt stroke inside its 32 pt frame; the pointer ring is 16 at 1.75.
 * The discs and their glyphs come from the shared sizing tables: Send 32 / 16 touch and 28 / 16 pointer, Stop 32 / 15
 * and 30 / 14, Attach 26 / 12 and 24 / 12. The ring's frame stays disc-sized, so its press area (28 pointer, 44 touch
 * with slop) is unchanged.
 */
const TOUCH_RING = TOOLBAR_RINGS.touch;
/** The context ring's size and stroke in both sizings, from `TOOLBAR_RINGS`. */
export const COMPOSER_RINGS = { touch: TOUCH_RING, pointer: TOOLBAR_RINGS.pointer } as const;

export const touchComposerControls = () => controlSizing() === "touch";
/** Touch-sized the Attach ring hangs 4 into the padding: its edge, not its glyph, sits near the composer's side. */
const ATTACH_RING_OVERHANG = 4;
/** The gap after Attach before the next control, touch-sized; the pointer sizing keeps the toolbar gap (4). */
const ATTACH_TOUCH_GAP = 6;

/**
 * `compact`: the phone's compact layout; a wide touch screen (iPad, tablet) keeps the earlier touch padding.
 * `labelSize`: the picker labels' type step; touch layouts always keep the touch picker metrics, while the pointer
 * `content` variant (New session) sizes its glyphs, caret and Attach disc with the composer input's content text.
 */
export function composerToolbarGeometry(touch: boolean, compact: boolean, labelSize: ToolbarLabelSize = "picker") {
  const sizing = touch ? "touch" : "pointer";
  const contentLabels = !touch && labelSize === "content";
  const glyphs = toolbarGlyphsFor(sizing, labelSize);
  const disc = TOOLBAR_DISC_SIZES[sizing];
  const gap = TOOLBAR_CONTROL_GAPS[sizing];
  const ring = COMPOSER_RINGS[sizing];
  const attachDisc = contentLabels ? TOOLBAR_CONTENT_ATTACH_SIZES.disc : TOOLBAR_ATTACH_SIZES[sizing];
  const attachSlop = Math.max(0, (touch ? TOUCH_TARGET : POINTER_TARGET) - attachDisc) / 2;
  const padding = touch ? (compact ? TOUCH_PADDING : WIDE_TOUCH_PADDING) : COMPOSER_PADDING;
  return {
    row: TOOLBAR_CONTROL_SIZES[sizing],
    disc,
    /** Attach's visible disc, its frame: smaller than the other discs, with hit slop to the full press target. */
    attachDisc,
    attachGlyph: contentLabels ? TOOLBAR_CONTENT_ATTACH_SIZES.glyph : TOOLBAR_ATTACH_GLYPH_SIZES[sizing],
    /** Hit slop on each side of Attach's frame that takes it to the full press target: 9 touch at 26, 2 pointer at 24. */
    attachSlop,
    /** The gap from Attach to the next control; never less than its slop, so the press areas stay clear. */
    attachGap: touch ? Math.max(ATTACH_TOUCH_GAP, attachSlop) : gap,
    /** A labelled picker's glyph. */
    glyph: glyphs.label.size,
    /** An icon-only control's glyph (a folded picker, Fullscreen). */
    iconGlyph: glyphs.icon.size,
    /** The caret after a picker's value, centred on the row: 13 pointer picker, 14 pointer content, 12 touch. */
    caret: TOOLBAR_CARET_SIZES[labelSize][sizing],
    gap,
    /** The gap between the editor's last line and the toolbar row: 8 pointer-sized; touch discs sit 6 into their
     * 44 pt row already, so none is added there. */
    inputGap: touch ? 0 : 8,
    ring: ring.size,
    ringStroke: ring.strokeWidth,
    /**
     * The hit slop on each side that takes a 32 pt touch disc to the 44 pt target (touchFloorSlop in the compact
     * layout; the same 6 on a touch iPad). Pointer sizing has none.
     */
    slop: touch ? touchFloorSlop(disc) ?? Math.max(0, (TOUCH_TARGET - disc) / 2) : undefined,
    top: padding.top,
    horizontal: padding.horizontal,
    bottom: padding.bottom,
  };
}

/** The New session screen's setup row over the text, its hairline included: 28 pt pickers pointer-sized, 44 on touch. */
export const COMPOSER_HEADER_HEIGHT = { touch: 45, pointer: 37 } as const;

export type ToolbarEdge = "attach" | "label" | "ring" | "disc" | "none";

export function toolbarOverhang(edge: ToolbarEdge, touch: boolean, compact: boolean): number {
  // The ring's frame is disc-sized, so its overhang is its inset: the visible ring stays on the text rail in both sizings.
  if (edge === "ring") return (TOOLBAR_DISC_SIZES[touch ? "touch" : "pointer"] - COMPOSER_RINGS[touch ? "touch" : "pointer"].size) / 2;
  if (!touch) return TOOLBAR_OVERHANG;
  const padding = compact ? TOUCH_PADDING : WIDE_TOUCH_PADDING;
  const discInset = padding.bottom + (TOOLBAR_CONTROL_SIZES.touch - TOOLBAR_DISC_SIZES.touch) / 2;
  switch (edge) {
    case "attach": return ATTACH_RING_OVERHANG;
    case "label": return TOOLBAR_LABEL_PADDING;
    case "disc": return padding.horizontal - discInset;
    case "none": return 0;
  }
}

export function resolveMaxInputHeight(windowHeight: number, compact: boolean): number {
  if (compact || !Number.isFinite(windowHeight) || windowHeight <= 0) return DEFAULT_MAX_INPUT_HEIGHT;
  return Math.max(DEFAULT_MAX_INPUT_HEIGHT, Math.floor(windowHeight * MAX_INPUT_VIEWPORT_RATIO));
}
