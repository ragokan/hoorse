// The body of an expanded tool call (inline in the timeline, at most `maxHeight` tall, scrolling inside).
import { cleanup, computed, effect, Image, keymap, Scroll, type ScrollEvent, type ScrollRef, signal, Text, untracked, View } from "nsh";
import { isCompact, isNative, pollWhileAppDataActive } from "../../../app";
import { appearanceSettings, codeFontStyle, ReadOnlyCodeView, textSize, UiText, pressCursor, cx } from "../../../ui";
import { lineHeightOf, stepLineHeight } from "../../../ui/appearance";
import { lineHeight, textRole } from "../../../ui/text";
import { type HostStore, LIVE_SHELL_OUTPUT_POLL_MS, loadStoredOriginal, type LiveShellOutput, type ToolCallDetail } from "../../../core/index";
import { Pressable } from "../../../ui/controls/pressable";
import type { ToolResultAttachment } from "@hoorse/protocol/opencode/tool-attachment";
import { toolImageOriginal } from "./tool-images";
import type { LiveShellOutputSource } from "../logic/live-shell-output";
import { useOptionalTimeline } from "../view-state";
import { buildHoorseToolDetailSections, type HoorseToolDetailSection } from "../logic/display/index";
import { binarySectionsOf, buildLineDiff, diffLinesToTexts, hasOnlyBlankHunkHeader, parseUnifiedDiff, patchAsTexts, prepareDiffText, preparePatchForDiffView, type DiffLine } from "../logic/diff";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { capAssistantMessageForRender } from "../logic/render-limit";
import { hasMeaningfulToolCallDetail } from "../logic/tool-call-detail-state";
import { isQuestionCard } from "../logic/question-model";
import { Markdown } from "../markdown/markdown";
import { CHROMIUM_WHEEL_LINE } from "../../../ui/controls/layout";
import { codeFenceLanguage, fencedCode } from "../../files/logic/code-fence";
import { CodeScroll } from "./code-scroll";
import { useSheetHiddenBottom } from "../../../ui/mobile/bottom-sheet";
import { DiffViewer } from "./diff-viewer";
import { QuestionAnswerContent } from "./question-answer";

/** Code text: mono (the face at its weight: `codeFontStyle()`), code size and its line height; lines kept as written. */
const CODE_TEXT = `font-mono ${textSize.code} ${lineHeight.code} select-text`;
const SCROLL_TEXT = `${CODE_TEXT} text-foreground`;
/** A command's text: secondary, under its green prompt. */
const SHELL_TEXT = `${CODE_TEXT} text-foreground-secondary`;
/** The frame of every boxed section: the line as it lands on the page, radius 11 (the code block's, the answered question's). */
const BOX = "rounded-[11px] border border-border-over-page";
/** A box of prose (plain text, reasoning): `surface2`. */
const SCROLL_AREA = `${BOX} bg-surface2`;
/** A box of code (a file's text, a search's lines, JSON): the well. */
const CODE_WELL = `${BOX} bg-surface-well`;
/** Padding inside a code well: 11 above and below, 14 at the sides. */
const WELL_PADDING = "px-[14px] py-[11px]";
/**
 * A well under a tool row or in the tool sheet is a box of its own (the code block's frame: mockup 01 draws no card around
 * an open row); in a card it is the well alone, and the card's ring is the one frame.
 */
const wellClass = (boxed: boolean) => (boxed ? CODE_WELL : "bg-surface-well");
/** The line number gutter (highlighted-content.tsx). */
const GUTTER_TEXT = `font-mono ${textSize.code} ${lineHeight.code} text-foreground-muted`;

type DetailWithScript = ToolCallDetail;

/** In a card, its sections reach the card's edges (an edit's diff, a command, a written file): the well bleeds between two lines. */
export function isFullBleed(detail: ToolCallDetail | undefined): boolean {
  return detail?.type === "edit" || detail?.type === "shell" || detail?.type === "write";
}

/**
 * An edit's diff for the native DiffView: the parsed lines (its preview limit and height estimate) and
 * the texts or prepared patch it draws. A unified diff with no hunks for the native parser falls back
 * to its rebuilt texts. Hidden characters are written out, in the lines and in what DiffView shows.
 */
function editDiffOf(detail: Extract<ToolCallDetail, { type: "edit" }>): {
  lines: DiffLine[];
  patch?: string;
  oldText?: string;
  newText?: string;
  binaryLines?: string[];
  binaryAfter?: boolean;
} {
  const lines = detail.unifiedDiff ? parseUnifiedDiff(detail.unifiedDiff) : buildLineDiff(detail.oldString ?? "", detail.newString ?? "");
  for (const line of lines) line.content = showHiddenCharacters(line.content);
  if (detail.unifiedDiff) {
    // Binary sections are dropped from the prepared patch and drawn as today's muted differ lines.
    const binary = binarySectionsOf(detail.unifiedDiff);
    const binaryLines = binary.lines.map((line) => showHiddenCharacters(line));
    const patch = preparePatchForDiffView(showHiddenCharacters(detail.unifiedDiff));
    const blankHeader = patch !== undefined && binaryLines.length === 0 && hasOnlyBlankHunkHeader(lines);
    if (patch !== undefined && !blankHeader) return { lines, patch, binaryLines, binaryAfter: binary.afterHunk };
    if (blankHeader) {
      // No header row and no blank last line; the rest is the two texts, a final newline kept as the patch says.
      const { rows, oldText, newText } = patchAsTexts(lines);
      return { lines: rows, oldText, newText };
    }
    if (binaryLines.length > 0) return { lines, oldText: "", newText: "", binaryLines, binaryAfter: false };
    const texts = diffLinesToTexts(lines);
    return { lines, oldText: prepareDiffText(texts.oldText), newText: prepareDiffText(texts.newText) };
  }
  return {
    lines,
    oldText: prepareDiffText(showHiddenCharacters(detail.oldString ?? "")),
    newText: prepareDiffText(showHiddenCharacters(detail.newString ?? "")),
  };
}

/** `lineNumberGutterWidth`: two digits at least, 0.62 em per digit, plus 12. */
function gutterWidth(maxLineNumber: number, fontSize: number): number {
  const digits = Math.max(2, String(maxLineNumber).length);
  return digits * Math.ceil(fontSize * 0.62) + 12;
}

/**
 * Rows a tool detail's code box grows with its text to, as the TSX code did before the Editor: the
 * surrounding details pane (capped at its own maxHeight, or filling the phone sheet) is what
 * scrolls. Past the cap the Editor shows a window of TOOL_CODE_WINDOW_ROWS and scrolls inside its box instead, so a
 * detail taller than the cap never makes a taller native view.
 */
const TOOL_CODE_MAX_ROWS = 1000;

/**
 * Rows a past-cap detail's Editor window shows (and mounts around). Past the cap the box no longer
 * grows with its text; a 1,000-row window mounted about 34k items for a 2,000-row read (about 16k
 * without a gutter), so the window is 400 rows: past-cap details mount like a small page.
 */
const TOOL_CODE_WINDOW_ROWS = 400;

/** A scrolling key handed from a tool code Editor (while focused) to the details pane around it. */
export type PaneScrollKey = "up" | "down" | "pageup" | "pagedown" | "home" | "end" | "space";

/** How far one arrow press scrolls the details pane: a code row. */
const toolPaneLine = () => lineHeightOf(appearanceSettings().codeFontSize, "code");

/**
 * A read or write's code in nsh's native read-only Editor (desktop; phones render
 * HighlightedLinesMobile below) (highlighted-content.tsx's HighlightedLines):
 * syntax colors from the file's name, long lines scrolling sideways inside the view, and - when
 * `startLine` is set (a read) - the file's own line numbers. The Editor has no first-line offset
 * in 0.9 (it numbers from 1 within the text shown), so inside the cap a TSX gutter column beside
 * the Editor carries them: one right-aligned text of the numbers joined by newlines at the same
 * code-line rows (tool code does not wrap and folding is off, so gutter and Editor rows match 1:1, and
 * the Editor does not scroll inside its box there). Past the cap the Editor scrolls inside its
 * 400-row window with no gutter at all: a gutter beside the Editor could not follow that scroll,
 * and the Editor's own gutter (correct only from line 1) cost about 9k extra mount items at
 * 2,000 rows - measured, so past-cap details carry no numbers, as a window scrolled by line
 * numbers from 1 could not promise them past the window either.
 */
function HighlightedLinesEditor(props: {
  content: string;
  filePath?: string | null;
  startLine?: number;
  codeFontSize: number;
  /** Scrolls the details pane: while the Editor has the focus, the pane's keys stay the pane's. */
  onPaneKey?: (key: PaneScrollKey) => void;
}) {
  // The Editor also breaks at a lone \r (and \r\n as one break), so count rows the same way or
  // the gutter beside it misnumbers every line after one.
  const rows = Math.max(1, props.content.replace(/\r\n?/g, "\n").split("\n").length);
  const focused = signal(false);
  // The Editor's own keys (arrows move its caret) would take the scrolling keys from the pane
  // around it; bound over it between focus and blur, they scroll the pane, as they did when the
  // code was plain text in it.
  effect(() => {
    if (!focused() || !props.onPaneKey) return;
    const onPaneKey = props.onPaneKey;
    return keymap.bind(
      {
        up: () => onPaneKey("up"),
        down: () => onPaneKey("down"),
        pageup: () => onPaneKey("pageup"),
        pagedown: () => onPaneKey("pagedown"),
        home: () => onPaneKey("home"),
        end: () => onPaneKey("end"),
        space: () => onPaneKey("space"),
      },
      { when: "always", overFocused: true, repeat: true },
    );
  });
  const startLine = props.startLine;
  const pastCap = rows > TOOL_CODE_MAX_ROWS;
  const showGutter = startLine !== undefined && !pastCap;
  const editor = () => (
    <ReadOnlyCodeView
      code={props.content}
      language={props.filePath ?? null}
      minRows={pastCap ? undefined : rows}
      maxRows={pastCap ? TOOL_CODE_WINDOW_ROWS : undefined}
      fontSize={props.codeFontSize}
      lineHeight={lineHeightOf(props.codeFontSize, "code")}
      onFocus={() => focused.set(true)}
      onBlur={() => focused.set(false)}
      testID="tool-code-editor"
      accessibilityLabel="Code"
      class={showGutter ? "min-w-0 flex-1" : "w-full"}
    />
  );
  if (!showGutter || startLine === undefined) return editor();
  const gutter = Array.from({ length: rows }, (_, index) => String(startLine + index)).join("\n");
  return (
    <View class="flex-row">
      <Text
        class={`${GUTTER_TEXT} text-right opacity-60`}
        style={[codeFontStyle(), { width: gutterWidth(startLine + rows - 1, props.codeFontSize), paddingRight: 12 }]}
        testID="tool-code-gutter"
      >
        {gutter}
      </Text>
      {editor()}
    </View>
  );
}

/**
 * A read or write's code on iOS/Android: a fenced code block in NSH's built-in code colors (TextView, as the file
 * view draws it), without line numbers. A tap on the read-only Editor raises the soft keyboard there, so the Editor
 * stays on desktop; `ScrollableTextSection` wraps it in `CodeScroll`.
 */
function HighlightedLinesMobile(props: { content: string; filePath?: string | null }) {
  const markdown = () => fencedCode(props.content, codeFenceLanguage(props.filePath ?? "", "native"));
  return <Markdown text={markdown()} testID="tool-code-block" />;
}

/** Tool code: the Editor on desktop, the built-in code block on iOS/Android (`isNative`). */
function HighlightedLines(props: {
  content: string;
  filePath?: string | null;
  startLine?: number;
  codeFontSize: number;
  onPaneKey?: (key: PaneScrollKey) => void;
}) {
  if (isNative) {
    return <HighlightedLinesMobile content={props.content} filePath={props.filePath} />;
  }
  return <HighlightedLinesEditor content={props.content} filePath={props.filePath} startLine={props.startLine} codeFontSize={props.codeFontSize} onPaneKey={props.onPaneKey} />;
}

function ShellDetailSection(props: { command: string; output: string | null | undefined; wrap?: boolean; boxed: boolean }) {
  const command = () => showHiddenCharacters(props.command.replace(/\n+$/, ""));
  const output = () => showHiddenCharacters((props.output ?? "").replace(/^\n+/, ""));
  const text = () => (
    <Text class={SHELL_TEXT} style={codeFontStyle()}>
      <Text class="text-status-success">$ </Text>
      {command()}
      {output().length > 0 ? `\n\n${output()}` : ""}
    </Text>
  );
  return (
    <View class="gap-2">
      <View class={cx("overflow-hidden", wellClass(props.boxed))}>
        {props.wrap ? (
          // A permission's command wraps rather than scrolling sideways (`wrap`).
          <View class="px-[13px] py-[9px]">{text()}</View>
        ) : (
          <CodeScroll contentClass="pr-4">
            <View class="min-w-full px-[13px] py-[9px]">{text()}</View>
          </CodeScroll>
        )}
      </View>
    </View>
  );
}

function ScrollableTextSection(props: {
  content: string;
  filePath?: string | null;
  startLine?: number;
  codeFontSize: number;
  boxed: boolean;
  onPaneKey?: (key: PaneScrollKey) => void;
}) {
  // Desktop: the Editor scrolls its long lines sideways itself (and, past TOOL_CODE_MAX_ROWS rows, its
  // text inside its 400-row window); inside the cap the box grows with its text and the
  // surrounding details scroll reaches the rest, as before. iOS/Android: CodeScroll over the
  // built-in code block, as before the Editor (it also reports the sideways scroll to the drawer).
  return (
    <View class="gap-2">
      <View class={wellClass(props.boxed)}>
        <View class={WELL_PADDING}>
          {isNative ? (
            <CodeScroll>
              <HighlightedLines
                content={showHiddenCharacters(props.content)}
                filePath={props.filePath}
                startLine={props.startLine}
                codeFontSize={props.codeFontSize}
              />
            </CodeScroll>
          ) : (
            <HighlightedLines
              content={showHiddenCharacters(props.content)}
              filePath={props.filePath}
              startLine={props.startLine}
              codeFontSize={props.codeFontSize}
              onPaneKey={props.onPaneKey}
            />
          )}
        </View>
      </View>
    </View>
  );
}

function ScrollablePlainTextSection(props: { text: string }) {
  return (
    <View class="gap-2">
      <View class={`${SCROLL_AREA} p-3`}>
        <UiText size="base" class="leading-[22px]" selectable>
          {showHiddenCharacters(props.text)}
        </UiText>
      </View>
    </View>
  );
}

/** Reasoning is Markdown; it reads as prose at the size plain text had (compact). */
function ReasoningSection(props: { text: string; streaming: boolean }) {
  return (
    <>
      {capAssistantMessageForRender(props.text).capped ? (
        <ScrollablePlainTextSection text={props.text} />
      ) : (
        <View class="gap-2">
          <View class={`${SCROLL_AREA} p-3`}>
            <Markdown text={props.text} compact streaming={props.streaming} />
          </View>
        </View>
      )}
    </>
  );
}

function CodeTextSection(props: { text: string }) {
  return (
    <View class="gap-2">
      <Text class={SCROLL_TEXT} style={codeFontStyle()}>{showHiddenCharacters(props.text)}</Text>
    </View>
  );
}

function SearchSections(props: { detail: Extract<ToolCallDetail, { type: "search" }>; boxed: boolean }) {
  const d = () => props.detail;
  return (
    <>
      {d().content ? (
        <View class="gap-2">
          <View class={cx(wellClass(props.boxed), WELL_PADDING)}>
            <CodeScroll>
              <Text class={SCROLL_TEXT} style={codeFontStyle()}>{showHiddenCharacters(d().content!)}</Text>
            </CodeScroll>
          </View>
        </View>
      ) : null}
      {d().filePaths?.length ? <CodeTextSection text={d().filePaths!.join("\n")} /> : null}
      {d().webResults?.length ? <CodeTextSection text={d().webResults!.map((entry) => `${entry.title}\n${entry.url}`).join("\n\n")} /> : null}
      {d().annotations?.length ? <CodeTextSection text={d().annotations!.join("\n\n")} /> : null}
    </>
  );
}

function serializeUnknownValue(value: unknown): string {
  try {
    return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
  } catch {
    return String(value);
  }
}

function TitledCodeSection(props: { title: string; value: string; wrap?: boolean }) {
  const text = () => <Text class={SCROLL_TEXT} style={codeFontStyle()}>{showHiddenCharacters(props.value)}</Text>;
  return (
    <>
      {props.value.length > 0 ? (
        <>
          <View class="flex-row items-center gap-2 border-b border-border px-3 py-2">
            <UiText size="base" color="foreground-muted">
              {props.title}
            </UiText>
          </View>
          <View class="gap-2">
            {props.wrap ? (
              <View class={cx(CODE_WELL, WELL_PADDING)}>{text()}</View>
            ) : (
              <CodeScroll class={CODE_WELL}>
                <View class={WELL_PADDING}>{text()}</View>
              </CodeScroll>
            )}
          </View>
        </>
      ) : null}
    </>
  );
}

function UnknownSections(props: { input: unknown; output: unknown; wrap?: boolean }) {
  const plainInput = () => (typeof props.input === "string" && props.output === null ? props.input : null);
  const sections = () =>
    [
      { title: "Input", value: props.input },
      { title: "Output", value: props.output },
    ].filter((entry) => hasMeaningfulToolCallDetail({ type: "unknown", input: entry.value ?? null, output: null }));
  return (
    <>
      {plainInput() !== null ? (
        <ScrollablePlainTextSection text={plainInput()!} />
      ) : (
        sections().map((section) => <TitledCodeSection title={section.title} value={serializeUnknownValue(section.value)} wrap={props.wrap} />)
      )}
    </>
  );
}

function FieldRows(props: { fields: { label: string; value: string }[] }) {
  return (
    <View class="gap-3">
      {props.fields.map((field) => (
        <View class="flex-row items-start gap-4">
          <UiText size="sm" color="foreground-muted" style={{ width: 120, lineHeight: stepLineHeight("base") }}>
            {field.label}
          </UiText>
          <UiText size="base" leading="base" class="min-w-0 flex-1" selectable>
            {showHiddenCharacters(field.value)}
          </UiText>
        </View>
      ))}
    </View>
  );
}

function HoorseDetailSection(props: { section: HoorseToolDetailSection }) {
  const s = () => props.section;
  return (
    <View class="gap-3 border-b border-border p-4">
      <UiText size="base" weight="medium">
        {s().title}
      </UiText>
      {s().kind === "prose" ? (
        <UiText size="content" leading="content" selectable>
          {showHiddenCharacters((s() as Extract<HoorseToolDetailSection, { kind: "prose" }>).text)}
        </UiText>
      ) : (
        <FieldRows fields={(s() as Extract<HoorseToolDetailSection, { kind: "fields" }>).fields} />
      )}
    </View>
  );
}

function SubAgentSections(props: { detail: Extract<ToolCallDetail, { type: "sub_agent" }> }) {
  const fields = () =>
    [
      { label: "Description", value: props.detail.description ?? "" },
      { label: "Host", value: props.detail.host ?? "" },
    ].filter((field) => field.value);
  return (
    <>
      {fields().length > 0 ? <FieldRows fields={fields()} /> : null}
      {props.detail.prompt ? (
        <View class="gap-2">
          <UiText size="sm" color="foreground-muted" style={{ width: 120, lineHeight: stepLineHeight("base") }}>
            Prompt
          </UiText>
          <ScrollablePlainTextSection text={props.detail.prompt} />
        </View>
      ) : null}
    </>
  );
}

/** One result file of a tool call's details (tool-call-details.tsx `ToolResultFiles`): an image, inline
 * or stored as `media:`, shows as a pressable image opening in the lightbox (the source's
 * `NativeUserMessageImage`); a stored original is read for its preview, and anything else keeps the
 * name/mime pill. */
function ToolResultFile(props: { file: NonNullable<ToolCallDetail["files"]>[number] }) {
  const env = useOptionalTimeline();
  const file = props.file;
  const stored = file.uri.startsWith("media:");
  const image = file.mime.startsWith("image/") && (file.uri.startsWith("data:image/") || (stored && !!env));
  // A stored image's preview, read from the host (its original again when opened).
  const preview = signal<string | "failed" | undefined>(undefined);
  effect(() => {
    if (!image || !stored || !env) return;
    let active = true;
    void loadStoredOriginal(env.host.api, file.uri, file.mime).then((original) => {
      if (active) preview.set(original.type === "uri" ? original.uri : "failed");
    });
    cleanup(() => (active = false));
  });
  const pill = (
    <View class="rounded-lg border border-border-over-page bg-surface1 px-3 py-2">
      <UiText size="sm" numberOfLines={1}>
        {file.name || file.mime}
      </UiText>
      <UiText size="sm" color="foreground-muted" numberOfLines={1}>
        {file.mime}
      </UiText>
    </View>
  );
  if (!image) return pill;
  const shown = () => (stored ? (preview() === "failed" ? null : preview()) : file.uri);
  const picture = (
    <If when={shown()} else={pill}>
      {(url) => (
        <Image src={url() as string} class="rounded-lg" style={{ maxWidth: 320, maxHeight: 320 }} accessibilityLabel={file.name || file.mime} />
      )}
    </If>
  );
  if (!env) return picture;
  const attachment: Extract<ToolResultAttachment, { kind: "image" }> = {
    kind: "image",
    uri: file.uri,
    mime: file.mime as Extract<ToolResultAttachment, { kind: "image" }>["mime"],
    name: file.name,
  };
  return (
    <Pressable
      accessibilityLabel="Open image attachment"
      testID="tool-result-file-image"
      onPress={() => env.view.openLightbox([toolImageOriginal(env.host, attachment)], 0, false)}
    >
      {picture}
    </Pressable>
  );
}

function ToolResultFiles(props: { files: NonNullable<ToolCallDetail["files"]> }) {
  return (
    <View class="flex-row flex-wrap items-start gap-2">
      {props.files.map((file) => (
        <ToolResultFile file={file} />
      ))}
    </View>
  );
}

function GeneratedMediaDetails(props: { detail: Extract<ToolCallDetail, { type: "generated_media" }>; onOpenFilePath?: (path: string) => void }) {
  return (
    <View class="gap-2">
      {props.detail.prompt ? <Text class={SCROLL_TEXT} style={codeFontStyle()}>{showHiddenCharacters(props.detail.prompt)}</Text> : null}
      {props.detail.output ? <Text class={SCROLL_TEXT} style={codeFontStyle()}>{showHiddenCharacters(props.detail.output)}</Text> : null}
      {props.detail.paths.map((path) =>
        props.onOpenFilePath ? (
          <View role="link" accessibilityLabel={`Open ${showHiddenCharacters(path)}`} onPress={() => props.onOpenFilePath!(path)} class={cx("py-2", pressCursor(false, { hand: true }))}>
            <UiText size="base" color="accent-bright" class="underline">
              {showHiddenCharacters(path)}
            </UiText>
          </View>
        ) : (
          <Text class={SCROLL_TEXT} style={codeFontStyle()}>{showHiddenCharacters(path)}</Text>
        ),
      )}
    </View>
  );
}

function ErrorSection(props: { errorText: string }) {
  return (
    <View class="gap-2">
      <UiText {...textRole("section")} color="status-danger-text" class="uppercase">
        Error
      </UiText>
      <View class="rounded-[10px] border border-status-danger/22 bg-status-danger/8 px-[11px] py-2">
        <Text class={`${CODE_TEXT} text-status-danger-text`} style={codeFontStyle()}>{showHiddenCharacters(props.errorText)}</Text>
      </View>
    </View>
  );
}

function LoadingSkeleton() {
  return (
    <View class="gap-2 p-3" testID="tool-call-loading-skeleton">
      <View class="h-3 w-full rounded-full bg-surface3" />
      <View class="h-3 rounded-full bg-surface3" style={{ width: "72%" }} />
      <View class="h-3 rounded-full bg-surface3" style={{ width: "48%" }} />
    </View>
  );
}


/**
 * An edit's diff, in its own component: the detail is read through a computed, so a growing edit (its
 * new text arriving lines at a time) updates the mounted DiffView's props in place instead of rebuilding
 * the section — and the view — on every update.
 */
function EditDiffSection(props: { detail: () => Extract<ToolCallDetail, { type: "edit" }>; boxed: boolean; wrap?: boolean }) {
  const diff = computed(() => editDiffOf(props.detail()));
  return (
    <View class="gap-2">
      <View class={cx("overflow-hidden", wellClass(props.boxed))}>
        <DiffViewer
          diffLines={diff().lines}
          patch={diff().patch}
          oldValue={diff().oldText}
          newValue={diff().newText}
          language={diff().patch === undefined ? props.detail().filePath : undefined}
          binaryLines={diff().binaryLines}
          binaryAfter={diff().binaryAfter}
          wrap={props.wrap}
        />
      </View>
    </View>
  );
}

function DetailSections(props: {
  toolName?: string;
  detail: DetailWithScript;
  streaming: boolean;
  codeFontSize: number;
  /** Its wells are boxes of their own (under a row, in the tool sheet); in a card they are the well alone. */
  boxed: boolean;
  /** A command's or an edit's well is a box too (under a row); in the sheet it fills the sheet's width. */
  boxedBleeds: boolean;
  wrap?: boolean;
  onPaneKey?: (key: PaneScrollKey) => void;
}) {
  const d = () => props.detail;
  const shell = () => d() as Extract<ToolCallDetail, { type: "shell" }>;
  const isShell = computed(() => d().type === "shell");
  const isEdit = computed(() => d().type === "edit");
  const hoorseSections = () =>
    d().type === "unknown" && props.toolName
      ? buildHoorseToolDetailSections(props.toolName, (d() as { input: unknown }).input, (d() as { output: unknown }).output)
      : null;
  return (
    <>
      {/* One section for a command's lifetime: its live output updates the text in place. */}
      {isShell() ? <ShellDetailSection command={shell().command} output={shell().output} wrap={props.wrap} boxed={props.boxedBleeds} /> : null}
      {isEdit() ? <EditDiffSection detail={() => d() as Extract<ToolCallDetail, { type: "edit" }>} boxed={props.boxedBleeds} wrap={props.wrap && isCompact()} /> : null}
      {(() => {
        const detail = d();
        switch (detail.type) {
          case "shell":
            return null;
          case "sub_agent":
            return <SubAgentSections detail={detail} />;
          case "edit":
            // Rendered by EditDiffSection above, so its updates reach the mounted DiffView.
            return null;
          case "write":
            return (
              <View class="gap-2">
                {detail.content ? (
                  <ScrollableTextSection content={detail.content} filePath={detail.filePath} codeFontSize={props.codeFontSize} boxed={props.boxed} onPaneKey={props.onPaneKey} />
                ) : null}
              </View>
            );
          case "read":
            return detail.content ? (
              <ScrollableTextSection
                content={detail.content}
                filePath={detail.filePath}
                startLine={detail.offset ?? 1}
                codeFontSize={props.codeFontSize}
                boxed={props.boxed}
                onPaneKey={props.onPaneKey}
              />
            ) : null;
          case "search":
            return <SearchSections detail={detail} boxed={props.boxed} />;
          case "fetch":
            return (
              <View class="gap-2">
                <View class={cx(wellClass(props.boxed), WELL_PADDING)}>
                  <CodeScroll>
                    <Text class={SCROLL_TEXT} style={codeFontStyle()}>{showHiddenCharacters(detail.result ? `${detail.url}\n\n${detail.result}` : detail.url)}</Text>
                  </CodeScroll>
                </View>
              </View>
            );
          case "plain_text":
            return detail.text ? <ScrollablePlainTextSection text={detail.text} /> : null;
          case "unknown":
            if (props.toolName === "thinking" && typeof detail.input === "string" && detail.output === null) {
              return <ReasoningSection text={detail.input} streaming={props.streaming} />;
            }
            return hoorseSections() ? (
              hoorseSections()!.map((section) => <HoorseDetailSection section={section} />)
            ) : (
              <UnknownSections input={detail.input} output={detail.output} wrap={props.wrap} />
            );
          default:
            return null;
        }
      })()}
    </>
  );
}

/** Whether the details have any section (what the source counts before choosing the empty state). */
export function hasDetailSections(input: { toolName?: string; detail?: ToolCallDetail; errorText?: string }): boolean {
  const d = input.detail;
  if (input.errorText) return true;
  if (!d) return false;
  if (isQuestionCard(d)) return true;
  if (d.script || d.files?.length) return true;
  if (d.type === "generated_media") return hasMeaningfulToolCallDetail(d);
  switch (d.type) {
    case "shell":
    case "edit":
    case "write":
    case "search":
    case "fetch":
      return d.type !== "search" || Boolean(d.content || d.filePaths?.length || d.webResults?.length || d.annotations?.length);
    case "read":
      return Boolean(d.content);
    case "plain_text":
      return Boolean(d.text);
    case "sub_agent":
      return Boolean(d.description || d.host || d.prompt);
    case "unknown":
      if (input.toolName === "thinking" && typeof d.input === "string" && d.output === null) return true;
      if (input.toolName && buildHoorseToolDetailSections(input.toolName, d.input, d.output)) return true;
      if (typeof d.input === "string" && d.output === null) return true;
      return [d.input, d.output].some((value) => hasMeaningfulToolCallDetail({ type: "unknown", input: value ?? null, output: null }));
    default:
      return false;
  }
}

export interface ToolCallDetailsContentProps {
  toolName?: string;
  detail?: ToolCallDetail;
  errorText?: string;
  /** Default 300; the timeline passes 400 (200 inside a group). */
  maxHeight?: number;
  /** Fill the height it is given instead of `maxHeight` (the compact tool call sheet). */
  fillAvailableHeight?: boolean;
  showLoadingSkeleton?: boolean;
  /** The reasoning text is still arriving. */
  streaming?: boolean;
  onOpenFilePath?: (path: string) => void;
  /** Wrap a shell command and a tool's JSON input and output, and on a phone an edit's diff, instead of scrolling them sideways (permission cards and the compact tool call sheet). */
  wrap?: boolean;
  /** Inside a card (the permission card), whose ring is the one frame: the sections draw their wells alone. */
  inCard?: boolean;
  /** A running command: its output so far shows until the part's own result arrives. */
  liveOutput?: LiveShellOutputSource;
  /** The sections' frame (the scroll view): the permission card's hairlines or side inset. */
  class?: string;
}

/** How far above the end a reader can be and still follow a running command's newest line (use-follow-end.ts). */
const FOLLOW_END_SLACK = 24;

/**
 * `useFollowEnd`: keeps a running command's newest line in view while the reader is at the end. Scrolling up
 * stops it; scrolling back to the end resumes it. It stays on once the command was seen running, so the
 * result's last lines come into view as well.
 */
function createFollowEnd(running: () => boolean) {
  const followed = signal(untracked(running));
  effect(() => {
    if (running()) followed.set(true);
  });
  let scroll: ScrollRef | undefined;
  let atEnd = true;
  let viewport = 0;
  let content = 0;
  let offsetY = 0;
  const follow = () => {
    if (!untracked(followed) || !atEnd || !scroll) return;
    scroll.scrollTo({ y: Math.max(0, content - viewport), animated: false });
  };
  // A scrolling key from a focused tool code Editor: arrows by a row, PageUp/PageDown and Space
  // by the pane's height, Home/End to its ends (clamped to what scrolls).
  const scrollByKey = (key: PaneScrollKey) => {
    if (!scroll) return;
    const maxY = Math.max(0, content - viewport);
    const target =
      key === "home"
        ? 0
        : key === "end"
          ? maxY
          : key === "up"
            ? offsetY - toolPaneLine()
            : key === "down"
              ? offsetY + toolPaneLine()
              : key === "pageup"
                ? offsetY - viewport
                : offsetY + viewport;
    scroll.scrollTo({ y: Math.min(Math.max(0, target), maxY), animated: false });
  };
  return {
    ref: (node: ScrollRef) => (scroll = node),
    scrollByKey,
    onScroll: (event: ScrollEvent) => {
      offsetY = event.offset.y;
      atEnd = event.contentSize.height - event.offset.y - event.size.height <= FOLLOW_END_SLACK;
    },
    viewport: (height: number) => {
      viewport = height;
      follow();
    },
    content: (height: number) => {
      content = height;
      follow();
    },
  };
}

// The newest window of each running command read so far (the source's query cache), so details that open
// again carry on from where the last read ended.
const liveReads = new WeakMap<HostStore, Map<string, LiveShellOutput>>();
const LIVE_READS_KEPT = 16;

/**
 * `useLiveShellOutput`: a running command's output so far, read every second while these details show and the
 * app's data is active (`pollWhileAppDataActive`). Undefined without a source, once the part's own result
 * takes over.
 */
function createLiveShellOutput(source: () => LiveShellOutputSource | undefined): () => string | undefined {
  const env = useOptionalTimeline();
  const output = signal<string | undefined>(undefined);
  // The row's source is made anew as its part updates: the read restarts only for another shell.
  const key = computed(() => {
    const current = source();
    return current ? `${current.sessionID}\u0000${current.shellID}` : null;
  });
  effect(() => {
    const id = key();
    const current = untracked(source);
    const host = env?.host;
    if (!id || !current || !host) return;
    let cache = liveReads.get(host);
    if (!cache) liveReads.set(host, (cache = new Map()));
    output.set(cache.get(id)?.output);
    untracked(() =>
      pollWhileAppDataActive(async () => {
        if (!host.connected()) return;
        const next = await host.readLiveShellOutput(current.sessionID, current.shellID, cache.get(id));
        cache.delete(id);
        cache.set(id, next);
        while (cache.size > LIVE_READS_KEPT) cache.delete(cache.keys().next().value!);
        if (untracked(key) === id) output.set(next.output);
      }, LIVE_SHELL_OUTPUT_POLL_MS),
    );
  });
  return () => (key() ? output() : undefined);
}

export function ToolCallDetailsContent(props: ToolCallDetailsContentProps) {
  // OpenCode keeps a running command's output out of its part until the command ends.
  const live = createLiveShellOutput(() => (props.detail?.type === "shell" ? props.liveOutput : undefined));
  const detail = (): ToolCallDetail | undefined => {
    const shown = props.detail;
    const output = live();
    return shown?.type === "shell" && output && !shown.output ? { ...shown, output } : shown;
  };
  // A row can open before progress names the shell, as while its permission is pending (`fromMount`).
  const followEnd = createFollowEnd(() => props.liveOutput !== undefined);
  const hiddenBottom = useSheetHiddenBottom();
  const hasSections = () => hasDetailSections({ toolName: props.toolName, detail: detail(), errorText: props.errorText });
  // What shows changes with the detail's kind, not each update: a running command's output updates in place, so
  // the details keep their scroll offset (and a selection) between reads.
  const shows = computed(() => (isQuestionCard(detail()) ? "question" : !hasSections() ? "empty" : "sections"));
  const hasDetail = computed(() => !!detail());
  return (
    <>
      {shows() === "question" ? (
        <QuestionAnswerContent detail={detail() as Extract<ToolCallDetail, { type: "question" }>} />
      ) : shows() === "empty" ? (
        props.showLoadingSkeleton ? (
          <LoadingSkeleton />
        ) : (
          // `emptyStateText`: inset like the details around it (`getCodeInsets` padding, 12).
          <UiText size="base" color="foreground-muted" class="p-3 italic" testID="tool-call-details-empty">
            No additional details available
          </UiText>
        )
      ) : (
        <Scroll
          ref={followEnd.ref}
          class={cx(props.fillAvailableHeight && "min-h-0 flex-1", props.class)}
          style={props.fillAvailableHeight ? undefined : { maxHeight: props.maxHeight ?? 300 }}
          onScroll={followEnd.onScroll}
          onLayout={(event) => followEnd.viewport(event.bounds.size.height)}
          // Glides like the message list around it (agent-stream-view.tsx).
          smoothWheel
          wheelLineHeight={CHROMIUM_WHEEL_LINE}
          testID="tool-call-details"
        >
          <View
            class={isFullBleed(detail()) ? "gap-2" : "gap-4"}
            style={{ paddingBottom: hiddenBottom() }}
            onLayout={(event) => followEnd.content(event.bounds.size.height)}
          >
          {hasDetail() ? (
            <DetailSections
              toolName={props.toolName}
              detail={detail()!}
              streaming={!!props.streaming}
              boxed={!props.inCard}
              boxedBleeds={!props.inCard && !props.fillAvailableHeight}
              codeFontSize={appearanceSettings().codeFontSize}
              wrap={props.wrap}
              onPaneKey={followEnd.scrollByKey}
            />
          ) : null}
          {detail()?.script ? (
            <>
              <TitledCodeSection title="Script" value={detail()!.script!.code} />
              <TitledCodeSection title="Script output" value={detail()!.script!.output ?? ""} />
            </>
          ) : null}
          {detail()?.files?.length ? <ToolResultFiles files={detail()!.files!} /> : null}
          {detail()?.type === "generated_media" && hasMeaningfulToolCallDetail(detail()) ? (
            <GeneratedMediaDetails detail={detail() as Extract<ToolCallDetail, { type: "generated_media" }>} onOpenFilePath={props.onOpenFilePath} />
          ) : null}
          {props.errorText ? <ErrorSection errorText={props.errorText} /> : null}
          </View>
        </Scroll>
      )}
    </>
  );
}

