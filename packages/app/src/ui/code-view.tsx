// The read-only code view over nsh's native Editor (nsh/base `Editor`, readOnly): a file's Source
// view and a tool call's read/write details draw their code through it, with the built-in syntax
// colours (nsh's fixed palette, shared with TextView's code blocks) instead of the app's JS grammars.
// The Editor's own chrome the TSX views never had stays off - folding markers, indent guides and
// the active-line band - and its keys, selection and copy are the Editor's. Line numbers run from
// 1 within the text shown: the Editor has no first-line offset in 0.9.
//
// The Editor shows no menu of its own, and its rows take the secondary click, so a menu around
// it never hears a right-click on the text. The view opens the app's menu from the Editor's own
// `onContextMenu`, anchored to the point it reports (Copy, Select all). On iOS/Android it also
// reports its sideways scroll to the drawer as `CodeScroll` did, so the drawer's open swipe
// fails while the code is scrolled right and scrolls it back instead.
import { Clipboard, cleanup, signal } from "nsh";
import { Editor, type EditorRef, type EditorStyles } from "nsh/base";
import { isNative } from "../app/platform/form-factor";
import { registerHorizontalScrollOffset, unregisterHorizontalScrollOffset } from "../app/layout/mobile-panels";
import { appearanceSettings, codeFontStyle, lineHeightOf } from "./appearance";
import { MENU_POPUP_CLASS, MenuItem } from "./controls/menu";
import { Popover } from "./controls/popover";

export interface ReadOnlyCodeViewProps {
  code: string;
  /** A language name, extension or file name/path, as the Editor resolves them; plain when none/unknown. */
  language?: string | null;
  /** The gutter's line numbers (from 1 within `code`), muted, outside the selection and the copy. */
  lineNumbers?: boolean;
  /** Long lines wrap at the width given; without it they scroll sideways inside the view. */
  softWrap?: boolean;
  /** The view grows with its text to at least this many rows (a file page). */
  minRows?: number;
  /** The view grows with its text up to this many rows, then its text scrolls (a tool detail). */
  maxRows?: number;
  /** Whether the text scrolls past its last line (the file view: not at all, the Editor owning the scroll). */
  scrollBeyondLastLine?: boolean;
  /** The Editor took the focus (a tool detail binds its pane keys between focus and blur). */
  onFocus?: () => void;
  /** The Editor lost the focus. */
  onBlur?: () => void;
  /** The Editor's ref, for scrolling it (a file view's line target). */
  ref?: (editor: EditorRef) => void;
  fontSize: number;
  lineHeight: number;
  testID?: string;
  accessibilityLabel?: string;
  class?: string;
}

/** The code face's weight as a class for the Editor's text rows: the Editor measures its font by
 * family/size/line only (no weight prop), and a monospace's advance widths do not change with
 * weight, so the class draws the face's weight (regular by default) without moving the text. */
/** The code face's weights (400, 550, 600, 650) on the tokens that draw those numbers now (the tokens moved 50 lighter). */
const WEIGHT_CLASSES: Record<string, string> = { "400": "font-regular", "500": "font-semibold", "600": "font-bold", "700": "font-extrabold" };

/** The Editor's parts: the caret is off; with line numbers the gutter's numbers end 12 pt short of the code, at the view's own edge, in tabular figures. */
const CARET_STYLES: EditorStyles = { caret: { backgroundColor: "transparent" } };
const LINE_NUMBER_STYLES: EditorStyles = {
  ...CARET_STYLES,
  gutter: { paddingLeft: 0, paddingRight: 12 },
  lineNumber: { fontVariant: ["tabular-nums"] },
};

let nextCodeViewId = 0;

export function ReadOnlyCodeView(props: ReadOnlyCodeViewProps) {
  let editor: EditorRef | undefined;
  // The drawer's horizontal-scroll report (timeline's `CodeScroll`): register this view's sideways
  // offset under its own id, only when whether it is scrolled right past 1 pt flips, and unregister
  // as it leaves. The Mac has no drawer swipe: nothing to report.
  let onScroll: ((event: { offset: { x: number } }) => void) | undefined;
  if (isNative) {
    const id = `read-only-code-view-${++nextCodeViewId}`;
    let scrolledRight = false;
    onScroll = ({ offset }) => {
      const right = offset.x > 1;
      if (right !== scrolledRight) {
        scrolledRight = right;
        registerHorizontalScrollOffset(id, right ? offset.x : 0);
      }
    };
    cleanup(() => unregisterHorizontalScrollOffset(id));
  }
  // Copy: the selection when there is one; with only a caret the Editor's copy takes just the
  // caret's line, so the whole text goes to the clipboard instead.
  const copyMenuSelection = async () => {
    if (!editor) {
      await Clipboard.writeText(props.code);
      return;
    }
    const selections = await editor.selections();
    const hasSelection = selections.some((s) => s.anchor.line !== s.head.line || s.anchor.column !== s.head.column);
    if (hasSelection) editor.run("copy");
    else await Clipboard.writeText(await editor.value());
  };
  // The copy menu, anchored to the pointer: the Editor's rows take the secondary click, so the
  // menu opens from the Editor's own onContextMenu, placed against the point it reports (in the
  // root view). Popover, not Menu/ContextMenu: only the popover takes a point anchor in nsh 0.9
  // (neither menu takes an anchor), and a long-press opens during the touch, where the dropdown's
  // sheet would take the touch-up as an outside press and close. Its surface is the context menu's
  // own (`MENU_POPUP_CLASS`, the same `MenuItem` rows), so the two look identical, and it opens at
  // the pointer with no gap (`offset={0}`, the context menu's own). Pointer-only: outside a `Menu`
  // its items take no arrow keys or Return (nsh 0.9 `MenuItem` registers keys only in a menu).
  const menuOpen = signal(false);
  const menuPoint = signal({ x: 0, y: 0 });
  const openMenuAt = (event: { x: number; y: number }) => {
    menuPoint.set({ x: event.x, y: event.y });
    menuOpen.set(true);
  };
  return (
    <>
      <Popover
        anchor={menuPoint()}
        open={menuOpen()}
        onOpenChange={(open) => menuOpen.set(open)}
        offset={0}
        class={MENU_POPUP_CLASS}
        testID={props.testID ? `${props.testID}-menu-content` : undefined}
      >
        <MenuItem label="Copy" testID={props.testID ? `${props.testID}-menu-copy` : undefined} onSelect={() => { menuOpen.set(false); void copyMenuSelection(); }} />
        <MenuItem label="Select all" testID={props.testID ? `${props.testID}-menu-select-all` : undefined} onSelect={() => { editor?.run("selectAll"); menuOpen.set(false); }} />
      </Popover>
      <Editor
        // No caret: a read-only view selects and copies, it does not place a caret to type at.
        styles={props.lineNumbers ? LINE_NUMBER_STYLES : CARET_STYLES}
        ref={(node) => {
          editor = node;
          if (node) props.ref?.(node);
        }}
        onFocus={props.onFocus}
        onBlur={props.onBlur}
        scrollBeyondLastLine={props.scrollBeyondLastLine}
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel ?? "Code"}
        value={props.code}
        language={props.language ?? undefined}
        readOnly
        lineNumbers={props.lineNumbers ?? false}
        folding={false}
        indentGuides={false}
        activeLine={false}
        softWrap={props.softWrap ?? false}
        minRows={props.minRows ?? null}
        maxRows={props.maxRows ?? null}
        fontFamily={codeFontStyle().fontFamily}
        fontSize={props.fontSize}
        lineHeight={props.lineHeight}
        classes={{ line: codeFontStyle().fontWeight ? WEIGHT_CLASSES[codeFontStyle().fontWeight!] : undefined, lineNumber: props.lineNumbers ? "text-foreground-muted" : undefined }}
        class={props.class ?? "flex-1"}
        onContextMenu={(event) => openMenuAt(event)}
        onScroll={onScroll}
      />
    </>
  );
}

/** The code size and line the chat's code block draws at (markdown.tsx `codeBlockCode`): the file Source view's. */
export function fileCodeViewMetrics(): { fontSize: number; lineHeight: number } {
  const { codeFontSize } = appearanceSettings();
  return { fontSize: codeFontSize, lineHeight: lineHeightOf(codeFontSize, "code") };
}