// The Appearance page's live preview: a diff of a fixed TypeScript change in the code font at the code size, in
// the theme's code colours on the code well (DiffView, as the timeline's diffs draw), under a content-size sample line.
// Draft sizes apply while typing (`overrides`).
import { Text, View } from "nsh";
import { DiffView } from "nsh/base";
import { appearanceSettings, bookText, codeFontStyle, cx, lineHeight, lineHeightOf, resolvedWeightClass, SettingsCard, textSize, weightClass } from "../../../ui";

export interface PreviewOverrides {
  contentFontSize?: number;
  codeFontSize?: number;
}

/** Snippets are TypeScript: the built-in highlighter picks the grammar from the language. */
const PREVIEW_LANGUAGE = "ts";

/**
 * The before and after of one fixed change, line for line. Lines stay short (42 characters at most) so the sample fits
 * the card at phone widths at the largest default code size (13).
 */
export const PREVIEW_BEFORE: readonly string[] = [
  "// Format a price for display",
  "export function price(c: number) {",
  "  const amount = c / 100;",
  '  return "$" + amount;',
  "}",
];

export const PREVIEW_AFTER: readonly string[] = [
  "// Format a price for display",
  "export function price(c: number): string {",
  "  const amount = c / 100;",
  "  return `$${amount.toFixed(2)}`;",
  "}",
];

/** The diff's rows: each line once, and the two changed lines again as their "-" and "+" rows. */
const PREVIEW_ROWS = PREVIEW_BEFORE.length + 2;

function validSize(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function AppearancePreview(props: { overrides?: PreviewOverrides }) {
  const contentStyle = () => {
    const size = validSize(props.overrides?.contentFontSize);
    return size === undefined ? undefined : { fontSize: size, lineHeight: lineHeightOf(size, "content") };
  };
  const codeSize = () => validSize(props.overrides?.codeFontSize) ?? appearanceSettings().codeFontSize;
  // DiffView fills the height it is given (a row of the diff is `lineHeight` pt), so the preview sizes it to its rows.
  const pitch = () => lineHeightOf(codeSize(), "code");
  return (
    <SettingsCard
      role="image"
      accessibilityLabel="Live preview of content typography and the code font size"
      class="py-2"
      testID="appearance-preview"
    >
      <Text class={cx("px-3 pb-2 text-foreground", textSize.content, lineHeight.content, bookText() && weightClass("book"))} style={contentStyle()} testID="appearance-preview-content">
        Readable content and code preview
      </Text>
      <View class="bg-surface-well">
        <DiffView
          oldValue={PREVIEW_BEFORE.join("\n")}
          newValue={PREVIEW_AFTER.join("\n")}
          language={PREVIEW_LANGUAGE}
          layout="unified"
          indicators="classic"
          lineNumbers={false}
          expandAll
          fontFamily={codeFontStyle().fontFamily}
          fontSize={codeSize()}
          lineHeight={pitch()}
          classes={{ content: resolvedWeightClass(codeFontStyle().fontWeight) }}
          styles={{ content: { fontWeight: codeFontStyle().fontWeight } }}
          style={{ height: PREVIEW_ROWS * pitch() }}
          testID="appearance-preview-diff"
        />
      </View>
    </SettingsCard>
  );
}
