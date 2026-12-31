// How a reply's text is set: the sizes and weights by where it stands, and the classes and styles of TextView's parts.
import { platform } from "nsh";
import type { TextViewClasses, TextViewStyles } from "nsh/base";
import { appearanceSettings, codeFontStyle, lineHeightOf, scaleFontSize } from "../../../ui/appearance";
import { codeWeightValue, weightClass, weightValue } from "../../../ui/design/weights";
import { chatBodyWeightClass, codeTextStyle, lineHeight, textRole, textSize, TRACKING } from "../../../ui/text";
import { cx } from "../../../ui/controls/shared";
import { isNative } from "../../../app";
import { FIND_MARK_CLASS } from "./code-block";

/** The gap between blocks: the mockup's 8. */
const BLOCK_GAP_CLASS = "gap-2";
/** A code block's padding (the mockup's `.cb`): 11 × 14 pointer, 10 × 12 wide touch, 8 × 10 on compact phones. */
const CODE_BLOCK_PADDING = isNative ? "px-[10px] py-2 md:px-3 md:py-[10px]" : "px-[14px] py-[11px]";

interface Typography {
  /** Inline code at the text's size, where the code size would stand over small text; else the code size. */
  inlineCodeSize: number | undefined;
  fontSize: number;
  /** The heading steps: h1–h4 scale with the chat text; h5 and h6 take the text's own size. */
  headingSizes: { h1: number; h2: number; h3: number; h4: number };
  sizeClass: string;
  leadingClass: string;
  colorClass: string;
  /** The root's weight, when the text has one of its own (the question's book); else the text's regular. */
  weightClass?: string;
  /** One weight step (50) heavier (the session stream asks): body book, code stays regular; headings stay bold (550) and strong stays semibold (500), both following Font weight. */
  heavier: boolean;
}

export function typography(compact: boolean | "compact" | "note" | "question", muted: boolean | "secondary", heavier = false): Typography {
  const settings = appearanceSettings();
  const sizes = scaleFontSize(settings.uiBaseFontSize, settings.contentFontSize, settings.codeFontSize);
  const role = compact === "question" ? textRole("question") : undefined;
  const step = role?.size ?? (compact === "compact" || compact === "note" ? compact : "base");
  return {
    fontSize: compact ? sizes[step] : sizes.content,
    inlineCodeSize: compact === "note" ? sizes.note : undefined,
    headingSizes: { h1: sizes.h1, h2: sizes.h2, h3: sizes.h3, h4: sizes.h4 },
    sizeClass: compact ? textSize[step] : textSize.content,
    leadingClass: compact ? lineHeight[role?.leading ?? "base"] : lineHeight.content,
    // The question role and the stream's body both draw at the chat body's weight (book); the question does not lift.
    weightClass: role?.weight === "book" || heavier ? chatBodyWeightClass() : weightClass("regular"),
    heavier,
    colorClass: muted === "secondary" ? "text-foreground-secondary" : muted ? "text-foreground-muted" : "text-foreground",
  };
}

/**
 * The `•` size and line height, by the text's size (the settings allow 10 to 21; the text's own lines are
 * `round(size × 1.4)`), that draw the desktop's disc. Measured on a Retina Mac against Chromium's
 * `disc` (headless shell, `-webkit-font-smoothing: antialiased`): the size gives SF's `•` the disc's ink (about a third
 * of the text's size across, as Chromium snaps it to device pixels), and the line height puts its middle near the
  * disc's (CoreText sets a fixed line's baseline on whole points, so the middle moves a point per two points of line
  * height).
  *
  * Each line height is the glyph's ascent less its descent (SF: 0.756 of its size), rounded up. NSH's macOS text
  * draws a measured frame again when it can, which keeps any line, but the timeline's markers are laid out again in a
  * box as tall as their line. There CoreText keeps the line only when its whole-point baseline lands in the box, which
  * needs a line height of at least round(ascent) − round(descent) − 1: every pair here has 1 or 2 pt to spare. Shorter
  * line heights drew no bullet in the timeline at 11, 14, 15, 17, 18, 20 and 21 px (timeline.bullets.screens.test.tsx
 * checks every size on a real macOS window). Against Chromium the disc is within 0.4 pt of its middle at 15 and 16 px;
 * at some sizes it is up to a point smaller across.
 */const BULLET_GLYPH: Record<number, readonly [size: number, leading: number]> = {
  10: [15, 12],
  11: [15, 12],
  12: [19, 15],
  13: [19, 15],
  14: [20, 16],
  15: [25, 19],
  16: [25, 19],
  17: [26, 20],
  18: [28, 22],
  19: [31, 24],
  20: [31, 24],
  21: [34, 26],
};
/** TextView draws the bullet with the font's `•`; the web engine leaves the marker to the browser, as the source does. */
const drawsBulletGlyph = !isNative && platform.os !== "web";

/**
 * Classes that draw the desktop's bullet in the macOS look, where SF's `•` at the text's size is
 * a 2.9 pt dot: an unordered list's column takes the size and line height of `BULLET_GLYPH`, and its rows set no
 * size of their own, so only the marker inherits them: every block in an item sets its own (`paragraph`, `list`,
 * headings, code, tables), and an ordered list's numbers keep the list's text.
 */
function bulletClasses(fontSize: number): string | null {
  if (!drawsBulletGlyph) return null;
  const [size, leading] = BULLET_GLYPH[Math.min(21, Math.max(10, Math.round(fontSize)))]!;
  return `text-[${size}px] leading-[${leading}px]`;
}

/** A heading: its size, the content line and the `tight` tracking (−0.01 em); the weight is the class's (bold, 550). */
function heading(fontSize: number) {
  return { fontSize, lineHeight: lineHeightOf(fontSize, "content"), letterSpacing: fontSize * TRACKING.tight };
}

/**
 * `code` is in the text color (styles.ts), except inside a link, where it takes the link's (InlineRenderers.js
 * `CodeRenderer`: `color: "inherit"` under a link): without a color of its own it takes the root's, or the link's.
 * Where the root is muted or a quote's, it keeps `text-foreground` (its links there stay that color).
 */
export function partClasses(t: Typography, codeInherits = true): TextViewClasses {
  const text = `${t.sizeClass} ${t.leadingClass}`;
  const bullet = bulletClasses(t.fontSize);
  const code = cx(`font-mono ${textSize.code} rounded-(--radius-legacy-5) border border-border bg-surface2 px-[5px] py-[1.5px]`, !codeInherits && "text-foreground");
  return {
    root: cx(text, t.colorClass, t.weightClass, BLOCK_GAP_CLASS, "selection:bg-terminal-selection-background"),
    paragraph: text,
    // 6 over the block gap puts a heading 14 under what precedes it.
    heading: cx("mt-[6px]", weightClass("bold")),
    heading6: "text-foreground-muted",
    list: cx(text, "gap-[2px]"),
    unorderedList: bullet,
    listItem: bullet ? null : text,
    // The markers are muted on every platform, as the mockup's are (the browser's own `<ol>`/`<ul>` markers take the text's).
    // The marker keeps the regular weight `BULLET_GLYPH` was measured at: the stream's book `•` drew a 4 pt disc at 16 px,
    // under Chromium's 5. TextView has no bullet-only marker class, so the stream's numbers keep it too.
    listMarker: cx("text-foreground-muted", bullet && t.heavier && weightClass("normal")),
    taskMarker: "h-[14px] w-[14px] rounded-(--radius-legacy-3) border border-foreground/30",
    taskMarkerChecked: "border-accent bg-accent text-accent-foreground",
    // A paragraph in an item is a span on the web (no block margin): an item's blocks sit together.
    listItemContent: "gap-0",
    // Code blocks: TextView's native frame (its built-in highlighting) dressed as Ink & Signal's well (`surface-well`,
    // a hairline, radius 11, padding 11 and 14; the copy actions float over the top trailing corner, 8 in).
    codeBlock: "rounded-(--radius-legacy-11) border border-border-over-page bg-surface-well",
    codeBlockHeader: "top-2 right-2",
    codeBlockCode: `font-mono ${textSize.code} text-foreground ${CODE_BLOCK_PADDING}`,
    // web/styles.js `codeStyle`: padding 1px 4px inside a 1px transparent border, which the fill extends under.
    code,
    // Inline code in a heading, bold text or a table header (code-weight.ts): the same, at that bolder weight.
    keyboard: code,
    // Strong text draws semibold (500 at Font weight 0), not the heaviest bold (550).
    strong: weightClass("semibold"),
    // Find in chat's mark (the `highlight` parts markDocumentOccurrence draws in); a reply's `<mark>` takes it too, as
    // TextView has one highlight part (its search parts are Find's native matches, not used).
    highlight: FIND_MARK_CLASS,
    // A disclosure's summary draws as strong text.
    summary: weightClass("semibold"),
    link: "text-accent-bright no-underline hover:underline",
    table: text,
    // Opaque and visible on the header and both stripes (`tableGridColor` in ui/tokens.ts).
    tableGrid: "rounded-(--radius-small) border-table-grid",
    // The source stripes body rows (surface0, surface1). TextView's position variants read a block's
    // place among blocks, not a row's among rows, so every row takes the first row's fill.
    tableRow: "bg-surface0",
    tableHead: "bg-surface2",
    tableCell: cx(text, "border-table-grid px-3 py-2"),
    tableHeaderCell: cx(t.sizeClass, weightClass("bold"), "text-foreground"),
    rule: "my-0 border-t border-border",
    image: "rounded-(--radius-legacy-8)",
    // GitHub alerts: NSH draws the box, glyph and title. The box takes the app's surface, and each kind its theme tint.
    alert: "bg-surface2",
    alertNote: "border-accent-bright",
    alertTip: "border-status-success",
    alertImportant: "border-status-merged",
    alertWarning: "border-status-warning",
    alertCaution: "border-status-danger",
  };
}

export function partStyles(t: Typography): TextViewStyles {
  return {
    // `code_inline`: the mono family at the default stack's regular weight (`codeTextStyle()`: the face's weight, else 400), in the stream too.
    code: { ...codeTextStyle(), ...(t.inlineCodeSize ? { fontSize: t.inlineCodeSize } : {}) },
    // A code block's code: the same face at its weight, on the code line (code size x 1.6). Selectable with its
    // document (the frame selects its text when the TextView is selectable). Its width is the block's: the direct path (a streaming
    // reply, a plain indented block) draws its code in a horizontal scroll, where a long line keeps one row, and so wraps in the
    // column as a fence's `wrap` does (prepareCodeBlocks) instead of jumping when the reply settles.
    codeBlockCode: { ...codeTextStyle(), lineHeight: lineHeightOf(appearanceSettings().codeFontSize, "code"), width: "100%" },
    // Code in a heading, bold text or a table header draws the code face's bold (600): the browser's `code` inherits the heading's
    // weight, and the native engines would take their own bold face (700) for a run in bold, so it is set here (code-weight.ts).
    keyboard: { fontFamily: codeFontStyle().fontFamily, fontWeight: `${codeWeightValue("bold")}` },
    // Strong text sets its weight explicitly too, so the native engines never take their own bold face (700).
    strong: { fontWeight: `${weightValue("semibold")}` },
    heading1: heading(t.headingSizes.h1),
    heading2: heading(t.headingSizes.h2),
    heading3: heading(t.headingSizes.h3),
    heading4: heading(t.headingSizes.h4),
    heading5: heading(t.fontSize),
    heading6: heading(t.fontSize),
  };
}
