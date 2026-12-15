// The port's block copy button (components/markdown/block-copy-button.tsx, for quotes), Find in chat's mark
// style, and the readied-document helpers for TextView's native code-block frame (below).
import { type TextLayoutLine, View, type ViewRef } from "nsh";
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import { Icon, IconButton, iconButtonFrameSize, rowIconHitSlop, Spinner } from "../../../ui";
import { copyStateLabel, createCopyFeedback } from "./copy";
import { NATIVE_HIGHLIGHT_MAX_BYTES, NATIVE_HIGHLIGHT_MAX_LINES } from "./native-highlight";
import { codeBlockMark } from "../find/matches";
import { getUtf8ByteLength } from "../logic/render-limit";

/** How far the copy glyph sits from the block's top and trailing edges: `SPACING[2] + SPACING[1]`. */
const GLYPH_INSET = 12;
/** The small icon frame (20) overhangs the 14 pt glyph on each side. */
const COPY_FRAME = 20;
const COPY_GLYPH = 14;
const COPY_INSET = GLYPH_INSET - (COPY_FRAME - COPY_GLYPH) / 2;

interface BlockCopyButtonProps {
  /** Writes the block; resolves false when there is nothing to copy. */
  onCopy: () => Promise<boolean>;
  /** The idle label ("Copy code"). */
  label: string;
}

/**
 * The copy control in a block's top trailing corner. Pointer sizing: shown while the block (the
 * nearest `group`) is hovered or holds the focus.
 */
export function BlockCopyButton(props: BlockCopyButtonProps) {
  const feedback = createCopyFeedback();
  const label = () => copyStateLabel(feedback.state(), props.label);
  return (
    <View
      class="absolute opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto"
      style={{ top: COPY_INSET, right: COPY_INSET }}
    >
      <IconButton
        size="small"
        icon="copy"
        accessibilityLabel={label()}
        tooltip={label()}
        tooltipPlacement="top"
        disabled={feedback.state() === "copying"}
        testID="block-copy-button"
        hitSlop={rowIconHitSlop(iconButtonFrameSize("small"))}
        onPress={() => void feedback.run(props.onCopy)}
      >
        {feedback.state() === "copying" ? (
          <Spinner size={COPY_GLYPH} color="foreground-muted" />
        ) : feedback.state() === "copied" ? (
          <Icon name="check" size={COPY_GLYPH} color="foreground-muted" hoverColor="foreground" />
        ) : feedback.state() === "failed" ? (
          <Icon name="circle-x" size={COPY_GLYPH} color="destructive-text" />
        ) : (
          <Icon name="copy" size={COPY_GLYPH} color="foreground-muted" hoverColor="foreground" />
        )}
      </IconButton>
    </View>
  );
}

/** Find in chat's mark (`bg-status-warning text-surface0`, the source's `::highlight`). */
export const FIND_MARK_CLASS = "bg-status-warning text-surface0";

/** A laid-out text holding Find's mark: what `revealTextRange` needs to place the match. */
export interface MarkedTextLayout {
  text: ViewRef;
  lines: readonly TextLayoutLine[];
  /** The mark's UTF-16 offsets in `content`. */
  start: number;
  end: number;
  /** The string the text shows (its spans' texts joined). */
  content: string;
}

// ---- TextView's native code blocks ----

/** A fenced code block opens in the source (a backtick or tilde fence at a line's start, however far
 * indented - list items indent theirs that far; a false positive only costs a parse): the gate for
 * parsing a text here so its blocks can be readied (prepareCodeBlocks). Plain indented code blocks (no
 * fence) are not detected: telling them from list continuations in the source alone would force such
 * replies onto the parsed path for no block's sake; they still highlight natively on the direct path, wrapped by the
 * code part's width (markdown.tsx `partStyles`), but a Find mark in one still parses, since Find forces a parse). */
export function hasFencedCodeBlock(source: string): boolean {
  return /^[ \t]*(`{3,}|~{3,})/m.test(source);
}

/** Past the native engine's bounds (50 KiB of UTF-8, 2,000 lines): the block stays plain. */
function pastNativeLimit(code: string): boolean {
  // UTF-8 takes at most 3 bytes per UTF-16 unit, so short code cannot be past the byte bound.
  if (code.length * 3 > NATIVE_HIGHLIGHT_MAX_BYTES && getUtf8ByteLength(code) > NATIVE_HIGHLIGHT_MAX_BYTES) return true;
  let lines = 1;
  for (let index = code.indexOf("\n"); index !== -1; index = code.indexOf("\n", index + 1)) {
    if (++lines > NATIVE_HIGHLIGHT_MAX_LINES) return true;
  }
  return false;
}

/** A code block's annotated content for a Find mark: the code as text pieces around one `highlight`. */
function markedContent(code: string, mark: { start: number; end: number }): TextViewInline[] {
  const pieces: TextViewInline[] = [];
  const before = code.slice(0, mark.start);
  if (before) pieces.push({ type: "text", text: before });
  pieces.push({ type: "highlight", content: [{ type: "text", text: code.slice(mark.start, mark.end) }] });
  const after = code.slice(mark.end);
  if (after) pieces.push({ type: "text", text: after });
  return pieces;
}

function prepareBlock(block: TextViewBlock): TextViewBlock {
  switch (block.type) {
    case "codeBlock": {
      const next = { ...block, wrap: true };
      if (pastNativeLimit(block.code)) delete next.language;
      const mark = codeBlockMark(block.id);
      if (mark) next.content = markedContent(block.code, mark);
      return next;
    }
    case "blockquote":
    case "details": {
      const children = prepareBlocks(block.children);
      return children === block.children ? block : { ...block, children };
    }
    case "list": {
      let changed = false;
      const items = block.items.map((item) => {
        const children = prepareBlocks(item.children);
        if (children === item.children) return item;
        changed = true;
        return { ...item, children };
      });
      return changed ? { ...block, items } : block;
    }
    case "custom": {
      if (!block.children) return block;
      const children = prepareBlocks(block.children);
      return children === block.children ? block : { ...block, children };
    }
    default:
      return block;
  }
}

function prepareBlocks(blocks: readonly TextViewBlock[]): TextViewBlock[] {
  let changed = false;
  const out = blocks.map((block) => {
    const prepared = prepareBlock(block);
    if (prepared !== block) changed = true;
    return prepared;
  });
  return changed ? out : (blocks as TextViewBlock[]);
}

/**
 * A parsed document ready for TextView's native code-block frame: its built-in highlighting (syntect,
 * Allsum's light/dark palette) instead of this port's grammars. Long lines wrap, as the port's block
 * wrapped them; a block past the limits above keeps no language and stays plain (a language syntect does
 * not know is left plain by the frame itself); Find's mark becomes the block's annotated `content`, which
 * the frame shows in place of the highlighted code, so a marked block loses its syntax colors while Find
 * is in it. The document as it is when nothing in it is a code block.
 */
export function prepareCodeBlocks(document: TextViewDocument): TextViewDocument {
  const blocks = prepareBlocks(document.blocks);
  let footnotes = document.footnotes;
  if (footnotes) {
    let changed = false;
    const prepared = footnotes.map((footnote) => {
      const children = prepareBlocks(footnote.children);
      if (children === footnote.children) return footnote;
      changed = true;
      return { ...footnote, children };
    });
    if (changed) footnotes = prepared;
  }
  if (blocks === document.blocks && footnotes === document.footnotes) return document;
  return footnotes === document.footnotes ? { ...document, blocks } : { ...document, blocks, footnotes };
}