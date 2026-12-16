// Tool-call diffs on nsh's native DiffView (rows/tool-call-details.tsx's edit section): one unified
// column, classic +/- indicators, every line shown, long lines scrolling sideways (or wrapping, where asked). DiffView is given the
// content's own height (estimated from the parsed lines, then corrected by its onScroll content size), so
// the details' scroll around it stays the one vertical scroller.
import { computed, signal, Text, View } from "nsh";
import { DiffView } from "nsh/base";
import { appearanceSettings, codeFontStyle, Icon, lineHeight, textSize, UiText } from "../../../ui";
import { lineHeightOf } from "../../../ui/appearance";
import { isDiffPreviewTooLarge, type DiffLine } from "../logic/diff";

/** The view's content insets, one stable object (a fresh one per render would rebuild its parts): 5 above and below, 12 after the longest line. */
const CONTENT_INSET = { top: 5, bottom: 5, right: 12 };
/** A row is a code line. */
function rowPitch(codeFontSize: number): number {
  return lineHeightOf(codeFontSize, "code");
}

/** The Tailwind weight class for the code face's weight (none by default: the stack's regular 400). */
function weightClass(weight: string | undefined): string {
  switch (weight) {
    case "500":
      return "font-semibold";
    case "600":
      return "font-bold";
    case "700":
      return "font-extrabold";
    default:
      return "font-regular";
  }
}

/** Rows the native view will make for these lines (a patch's @@ lines are its hunk separators and a
 * multi-file patch's file headers are rows; a "No newline" marker is not a row). */
function rowCount(lines: readonly DiffLine[]): number {
  return lines.reduce((count, line) => count + (line.type === "header" && line.content.startsWith("\\") ? 0 : 1), 0);
}

export function DiffTooLargeState(props: { description?: string }) {
  return (
    <View class="flex-1 items-center justify-center gap-3 px-6 pt-16" testID="diff-too-large">
      <Icon name="file-exclamation-point" size="lg" color="foreground-muted" />
      <View class="items-center gap-1" style={{ maxWidth: 360 }}>
        <UiText size="base" class="text-center">
          This diff is too large to preview
        </UiText>
        <UiText size="sm" color="foreground-muted" class="text-center">
          {props.description ?? "Narrow the comparison to preview it here"}
        </UiText>
      </View>
    </View>
  );
}

export interface DiffViewerProps {
  /** The parsed lines (the preview limit and the first-frame height estimate are theirs). */
  diffLines: DiffLine[];
  /** The old text, when the diff is two texts. */
  oldValue?: string;
  /** The new text, when the diff is two texts. */
  newValue?: string;
  /** A unified diff (prepared for DiffView's parser), when the diff is a patch; its files name their
   * own languages, so the language prop stays unset then. */
  patch?: string;
  /** The language (name, extension or file name) of the two texts. */
  language?: string;
  /** Binary sections' differ lines, drawn as muted rows (DiffView gets no binary file). */
  binaryLines?: string[];
  /**
   * Draw the binary lines after the diff (their section followed the hunks) instead of before it. A
   * binary section in the middle of a patch groups with the others at that one side instead of staying
   * in place: keeping its place would split the patch into per-file DiffViews with per-piece heights,
   * a restructure for a rare case.
   */
  binaryAfter?: boolean;
  emptyLabel?: string;
  /** Long lines wrap at the view's width instead of scrolling sideways (the signs stay at their line's first row). */
  wrap?: boolean;
}

/**
 * A tool call's diff on the native DiffView: unified, classic indicators, no line numbers (the TSX
 * viewer had none; a two-text diff's would count from the snippet), every line shown. Its rows, changed words and signs
 * take the theme's `diff-*` tokens (`classes` below, the mockup's 11% and 24 / 26% tints); the parts keep the app's
 * surfaces and code face.
 */
export function DiffViewer(props: DiffViewerProps) {
  // Stable booleans: a growing diff's new lines array must not rebuild these branches (remounting DiffView).
  // DiffView takes its source as plain props: a spread would be read once, and a growing diff's text would not follow.
  const tooLarge = computed(() => isDiffPreviewTooLarge(props.diffLines));
  const isEmpty = computed(() => props.diffLines.length === 0);
  // The view's own row height once laid out (its onScroll content size); the estimate sizes its first frame.
  const contentHeight = signal(0);
  const height = () => {
    const measured = contentHeight();
    const pitch = rowPitch(appearanceSettings().codeFontSize);
    // The estimate counts the binary lines among the parsed lines; the measured size is DiffView's alone.
    return measured > 0 ? measured + (props.binaryLines?.length ?? 0) * pitch : rowCount(props.diffLines) * pitch + CONTENT_INSET.top + CONTENT_INSET.bottom;
  };
  /** Today's muted context row for a binary section (its differ line): one code line, the diff's row pitch (no vertical padding). */
  const binaryRows = () =>
    (props.binaryLines ?? []).map((text) => (
      <Text class={`font-mono ${textSize.code} ${lineHeight.code} text-foreground-muted select-text px-3`} style={codeFontStyle()}>
        {text}
      </Text>
    ));
  // The well, the theme's own green and red for the rows, their changed words and the gutter's signs.
  const classes = computed(() => ({
    content: weightClass(codeFontStyle().fontWeight),
    gutter: "bg-surface-well",
    separator: "bg-surface-well",
    fileHeader: "bg-surface-well",
    lineAdded: "bg-diff-add-line",
    lineDeleted: "bg-diff-remove-line",
    wordAdded: "bg-diff-add-highlight",
    wordDeleted: "bg-diff-remove-highlight",
    indicatorAdded: "text-diff-addition",
    indicatorDeleted: "text-diff-deletion",
  }));
  const onScroll = (event: { contentSize: { height: number } }) => {
    const measured = Math.round(event.contentSize.height);
    if (measured > 0 && measured !== contentHeight()) contentHeight.set(measured);
  };
  return (
    <>
      {tooLarge() ? (
        <DiffTooLargeState description="Use your development tools to inspect this change" />
      ) : isEmpty() ? (
        <View class="items-center justify-center p-4">
          <UiText size="base" color="foreground-muted">
            {props.emptyLabel ?? "No changes to display"}
          </UiText>
        </View>
      ) : (
        // The label is the TSX viewer's accessible name (its lines' texts, trimmed and space-joined),
        // which the native view's aggregated texts no longer produce.
        <View
          class="overflow-hidden bg-surface-well"
          testID="diff-viewer"
          accessibilityLabel={props.diffLines.map((line) => line.content.trim()).join(" ")}
          style={{ height: height() }}
        >
          {props.binaryAfter ? null : binaryRows()}
          <DiffView
            class="flex-1"
            patch={props.patch}
            oldValue={props.oldValue}
            newValue={props.newValue}
            language={props.language}
            layout="unified"
            indicators="classic"
            lineNumbers={false}
            expandAll
            fontFamily={codeFontStyle().fontFamily}
            fontSize={appearanceSettings().codeFontSize}
            lineHeight={rowPitch(appearanceSettings().codeFontSize)}
            contentInset={CONTENT_INSET}
            softWrap={props.wrap}
            classes={classes()}
            onScroll={onScroll}
          />
          {props.binaryAfter ? binaryRows() : null}
        </View>
      )}
    </>
  );
}