// Adapted from Apache-2.0 licensed code; see LICENSE. It covers the text file panel (too large,
// the Preview and Source views and the line target), the toolbar (TextFileToolbar),
// the code view (FileCodeView) and the text read hook (useFileText).
// Files only reads. The source is a read-only native Editor over the file's whole text, highlighted by the
// file's name, on every platform: the Editor makes only the rows in view, and a tap on it does not raise the
// soft keyboard.

import { cleanup, computed, effect, signal, untracked, View, type JSX } from "nsh";
import type { EditorRef } from "nsh/base";
import { fileCodeViewMetrics, ReadOnlyCodeView, SegmentedControl, toast, UiText } from "../../../ui";
import { copyText } from "../state/host-actions";
import type { PanelFile } from "../logic/file-handle";
import { formatFileSize } from "../../../core/ext/format";
import { MAX_PREVIEW_BYTES, MAX_VIEWABLE_BYTES } from "../logic/format";
import { isCompact, type SidePanelScope } from "../../../app";
import { resolveIconButtonGapHitSlop } from "../../../ui/controls/icon-button";
import { controlSizingForLayout, type ControlSizing } from "../../../ui/mobile/sizing";
import { createFileRead } from "./file-read";
import { FilePanelLoading } from "./loading";
import { MarkdownPreview } from "./previews";
import { PaneContentToolbar, paneContentToolbarTrailingPadding, ToolbarButton } from "./tree-primitives";

export type TextFileView = "preview" | "source";

export interface FileLocation {
  path: string;
  lineStart?: number;
  lineEnd?: number;
}

const CENTER_STATE = "flex-1 items-center justify-center gap-3 p-4";

/**
 * The view a panel with a preview shows. It opens on Preview, and on Source for a line target or a
 * file over the preview budget; each later line target switches to Source again (useTextFileView).
 */
export function createTextFileView(location: () => FileLocation, revision: () => number, size: number) {
  const lineTarget = () => (location().lineStart ? revision() : null);
  const view = signal<TextFileView>(untracked(lineTarget) === null && size <= MAX_PREVIEW_BYTES ? "preview" : "source");
  let shownLineTarget = untracked(lineTarget);
  effect(() => {
    const target = lineTarget();
    if (target !== null && target !== shownLineTarget) {
      shownLineTarget = target;
      view.set("source");
    }
  });
  return view;
}

/** The file panel's small toolbar buttons (Copy path) sit 4 pt from the next control (`gap-1`): half the gap sideways, 4 pt vertically, none on touch. */
export function fileToolbarButtonHitSlop(sizing: ControlSizing) {
  return resolveIconButtonGapHitSlop(4, sizing);
}

/**
 * The text file panel's toolbar: the file's size and lines, then Copy path and, when the panel has a
 * preview, the Preview|Source control.
 */
export function TextFileToolbar(props: {
  /** What Copy path copies. */
  absolutePath: string;
  size: number;
  lineCount: number;
  view?: TextFileView;
  onViewChange?: (view: TextFileView) => void;
}) {
  const hasViewControl = () => Boolean(props.view && props.onViewChange);
  // ToolbarButton takes `compact={isCompact()}`; its small pointer buttons cap their slop to the 4 pt gap.
  const buttonSlop = () => fileToolbarButtonHitSlop(controlSizingForLayout(isCompact()));
  const copyPath = () => {
    void copyText(props.absolutePath)
      .then(() => toast.copied("path"))
      .catch(() => toast.error("Copy failed"));
  };
  return (
    <View class="shrink-0">
      <PaneContentToolbar testID="file-panel-bar">
        <View
          class="h-full flex-row items-center gap-3 pl-3"
          style={{ paddingRight: paneContentToolbarTrailingPadding(hasViewControl() ? "framed" : "glyph") }}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <View accessibilityLabel={`File size ${formatFileSize(props.size)}`}>
              <UiText size="sm" color="foreground-muted" numberOfLines={1} testID="file-panel-size">
                {formatFileSize(props.size)}
              </UiText>
            </View>
            <UiText size="sm" color="foreground-muted" numberOfLines={1} testID="file-panel-lines">
              {`${props.lineCount.toLocaleString()} lines`}
            </UiText>
          </View>
          <View class="shrink-0 flex-row items-center gap-1">
            <ToolbarButton label="Copy path" icon="copy" hitSlop={buttonSlop()} testID="file-copy-path" onPress={copyPath} />
            <If when={hasViewControl()}>
              <SegmentedControl
                size="xs"
                value={props.view!}
                onChange={(value) => props.onViewChange?.(value as TextFileView)}
                testID="file-preview-mode"
                options={[
                  { value: "preview", label: "Preview", testID: "file-mode-preview" },
                  { value: "source", label: "Source", testID: "file-mode-source" },
                ]}
              />
            </If>
          </View>
        </View>
      </PaneContentToolbar>
    </View>
  );
}

/** A line to bring into view, numbered within the code shown; `revision` repeats a request. */
interface CodeScrollTarget {
  line: number;
  revision: number;
}

/**
 * Read-only code in nsh's native Editor: the file's text, highlighted by the file's name, wrapping as the
 * chat's code block wrapped it, with the Editor's selection and copy. The Editor owns the scroll (sized by the
 * panel, not grown to the page and scrolled outside), and a line target is revealed in it by line. The code
 * sits on the panel's surface, with no card around it, and its gutter numbers each line (not selected or copied).
 */
function FileCodeViewEditor(props: { code: string; path: string; scrollTarget: CodeScrollTarget | null }) {
  const metrics = () => fileCodeViewMetrics();
  let editor: EditorRef | undefined;
  const editorReady = signal(false);
  let revealed: number | null = null;
  effect(() => {
    const target = props.scrollTarget;
    editorReady();
    // Once per request: a re-read recomputes the target (a new object, the same revision) and must not undo the reader's scroll.
    if (!target || !editor || revealed === target.revision) return;
    revealed = target.revision;
    // The Editor's lines are from 0; the reveal waits for its first layout if it has none yet.
    editor.revealPosition({ line: target.line - 1, column: 0 }, true);
  });
  // The gutter's numbers start at the header's 12 pt (pl-3); the code follows them.
  return (
    <View class="min-h-0 flex-1 p-3" testID="file-code-viewer">
      <View class="min-h-0 flex-1" testID="file-code-block">
        <ReadOnlyCodeView
          code={props.code}
          language={props.path}
          lineNumbers
          softWrap
          class="flex-1"
          scrollBeyondLastLine={false}
          ref={(node) => {
            editor = node;
            editorReady.set(true);
          }}
          fontSize={metrics().fontSize}
          lineHeight={metrics().lineHeight}
          testID="file-code-editor"
          accessibilityLabel="File code"
        />
      </View>
    </View>
  );
}

/**
 * Mount lazily, then hide instead of replacing (RetainedView): the view that is not showing keeps its
 * scroll position. It mounts once it shows while its tab does.
 */
export function RetainedView(props: { active: boolean; tabActive: () => boolean; children: JSX.Element; testID?: string }) {
  const showing = () => props.tabActive() && props.active;
  const visited = signal(untracked(showing));
  effect(() => {
    if (showing() && !untracked(visited)) visited.set(true);
  });
  return (
    <If when={visited()}>
      <View class="min-h-0" style={{ flex: props.active ? 1 : 0, display: props.active ? "flex" : "none" }} testID={props.testID}>
        {props.children}
      </View>
    </If>
  );
}

/** What a text panel knows about its tab. */
export interface TextFilePanelProps {
  scope: SidePanelScope;
  file: PanelFile;
  absolutePath: string;
  location: () => FileLocation;
  revision: () => number;
  /** The tab is the one showing (reactive). */
  active: () => boolean;
  /** The panel's Preview; with one, the toolbar switches between Preview and Source. */
  preview?: "markdown";
}

/**
 * A text file in the read-only code viewer, re-read when it changes on disk. With a preview, the
 * Preview and Source views share the one read.
 */
export function TextFilePanel(props: TextFilePanelProps) {
  // The stat changes as the file does: a file that grows past the budget stops being read.
  const size = signal(untracked(() => props.file.size));
  const unwatch = props.file.watch(() => size.set(props.file.size));
  cleanup(unwatch);
  return (
    <If when={size() <= MAX_VIEWABLE_BYTES} else={<TooLargeTextFile size={size()} />}>
      <ReadableTextFile {...props} size={size} />
    </If>
  );
}

function TooLargeTextFile(props: { size: number }) {
  return (
    <View class={CENTER_STATE} testID="file-source-too-large">
      <UiText color="foreground-muted" class="text-center">
        {"This file is too large to display"}
      </UiText>
      <UiText color="foreground-muted" class="text-center">
        {formatFileSize(props.size)}
      </UiText>
    </View>
  );
}

function ReadableTextFile(props: TextFilePanelProps & { size: () => number }) {
  const text = createFileRead(props.file, () => props.file.readText());
  const view = createTextFileView(props.location, props.revision, untracked(props.size));
  const content = () => {
    const t = text();
    return t.status === "ready" ? t.value : "";
  };
  return (
    <If when={text().status !== "loading"} else={<FilePanelLoading />}>
      <If
        when={text().status !== "error"}
        else={
          <View class={CENTER_STATE}>
            <UiText color="destructive-text" class="text-center">
              {(text() as { error?: string }).error || "Failed to load file"}
            </UiText>
          </View>
        }
      >
        <CodeFile
          text={content}
          path={props.location().path}
          size={props.size}
          absolutePath={props.absolutePath}
          scope={props.scope}
          location={props.location}
          revision={props.revision}
          active={props.active}
          preview={props.preview}
          view={view}
        />
      </If>
    </If>
  );
}

function CodeFile(props: {
  text: () => string;
  path: string;
  size: () => number;
  absolutePath: string;
  scope: SidePanelScope;
  location: () => FileLocation;
  revision: () => number;
  active: () => boolean;
  preview?: "markdown";
  view: ReturnType<typeof createTextFileView>;
}) {
  const target = computed(() => {
    const line = props.location().lineStart;
    return line ? { line, revision: props.revision() } : null;
  });
  const lineCount = computed(() => props.text().split("\n").length);
  // The Editor makes only the rows in view, so the whole file is one view and a line target is revealed in it.
  const scrollTarget = computed<CodeScrollTarget | null>(() => {
    const request = target();
    return request && request.line <= lineCount() ? { line: request.line, revision: request.revision } : null;
  });
  const showPreview = () => props.preview !== undefined && props.view() === "preview";
  // Keep a change on disk from reparsing the hidden preview until it is shown again.
  let shown = untracked(props.text);
  const previewText = computed(() => {
    if (showPreview()) shown = props.text();
    return shown;
  });
  const source = () => <FileCodeViewEditor code={props.text()} path={props.path} scrollTarget={scrollTarget()} />;
  return (
    <View class="min-h-0 flex-1" testID="file-text-panel">
      <TextFileToolbar
        absolutePath={props.absolutePath}
        size={props.size()}
        lineCount={lineCount()}
        view={props.preview ? props.view() : undefined}
        onViewChange={props.preview ? (next) => props.view.set(next) : undefined}
      />
      {props.preview ? (
        <>
          <RetainedView active={showPreview()} tabActive={props.active} testID="file-preview-view">
            <MarkdownPreview text={previewText()} path={props.location().path} scope={props.scope} />
          </RetainedView>
          <RetainedView active={!showPreview()} tabActive={props.active} testID="file-source-view">
            {source()}
          </RetainedView>
        </>
      ) : (
        source()
      )}
    </View>
  );
}
