// Adapted from Apache-2.0 licensed code; see LICENSE. It covers the text file panel (too large,
// the Preview and Source views, the code pages and the line target), the toolbar (TextFileToolbar),
// the code view (FileCodeView) and the text read hook (useFileText).
// Files only reads. The source is a read-only native Editor over the file's whole text, highlighted by the
// file's name, on every platform: the Editor makes only the rows in view, and a tap on it does not raise the
// soft keyboard.

import { cleanup, computed, effect, signal, untracked, View, type JSX } from "nsh";
import type { EditorRef } from "nsh/base";
import { fileCodeViewMetrics, ReadOnlyCodeView, SegmentedControl, toast, UiText } from "../../../ui";
import { copyText } from "../state/host-actions";
import { codePageForLine, splitCodePages, WHOLE_FILE_LIMITS, type CodePage } from "../logic/code-pages";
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

/** Previous, Next and Copy path sit 4 pt apart (`gap-1`): half the gap sideways, 4 pt vertically, none on touch. */
export function filePagerButtonHitSlop(sizing: ControlSizing) {
  return resolveIconButtonGapHitSlop(4, sizing);
}

/** The lines the viewer shows of a file too large for one page, and how to move between pages. */
export interface CodePager {
  firstLine: number;
  lastLine: number;
  onPrevious?: () => void;
  onNext?: () => void;
}

/**
 * The text file panel's toolbar: the file's size and lines, the page shown, then Copy path and, when
 * the panel has a preview, the Preview|Source control.
 */
export function TextFileToolbar(props: {
  /** What Copy path copies. */
  absolutePath: string;
  size: number;
  lineCount: number;
  pager?: CodePager;
  view?: TextFileView;
  onViewChange?: (view: TextFileView) => void;
}) {
  const hasViewControl = () => Boolean(props.view && props.onViewChange);
  // ToolbarButton takes `compact={isCompact()}`; its small pointer buttons cap their slop to the 4 pt gap.
  const pagerSlop = () => filePagerButtonHitSlop(controlSizingForLayout(isCompact()));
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
            <If when={props.pager}>
              <ToolbarButton
                label="Previous lines"
                icon="chevron-left"
                disabled={!props.pager?.onPrevious}
                hitSlop={pagerSlop()}
                testID="file-code-previous-page"
                onPress={() => props.pager?.onPrevious?.()}
              />
              <UiText size="sm" color="foreground-muted" numberOfLines={1} testID="file-code-page">
                {`${props.pager?.firstLine.toLocaleString()}–${props.pager?.lastLine.toLocaleString()}`}
              </UiText>
              <ToolbarButton
                label="Next lines"
                icon="chevron-right"
                disabled={!props.pager?.onNext}
                hitSlop={pagerSlop()}
                testID="file-code-next-page"
                onPress={() => props.pager?.onNext?.()}
              />
            </If>
            <ToolbarButton label="Copy path" icon="copy" hitSlop={pagerSlop()} testID="file-copy-path" onPress={copyPath} />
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
 * sits on the panel's surface, with no card around it. No line numbers yet.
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
  // The Editor's text sits 4 pt inside its edge, so 8 pt here puts the code on the header's 12 pt (pl-3).
  return (
    <View class="min-h-0 flex-1 py-3 pl-2 pr-3" testID="file-code-viewer">
      <View class="min-h-0 flex-1" testID="file-code-block">
        <ReadOnlyCodeView
          code={props.code}
          language={props.path}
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
  // The Editor makes only the rows in view, so the whole file is one page on every platform.
  const pages = computed<CodePage[]>(() => splitCodePages(props.text(), WHOLE_FILE_LIMITS));
  const target = computed(() => {
    const line = props.location().lineStart;
    return line ? { line, revision: props.revision() } : null;
  });
  const pageIndex = signal(untracked(() => (target() ? codePageForLine(pages(), target()!.line) : 0)));
  // Each new line request shows the page holding that line.
  let shownTarget = untracked(target)?.revision ?? null;
  effect(() => {
    const request = target();
    if (!request || request.revision === shownTarget) return;
    shownTarget = request.revision;
    pageIndex.set(codePageForLine(untracked(pages), request.line));
  });
  // A re-read can shorten the file; the last page stands in for a page that is gone.
  const index = computed(() => Math.min(pageIndex(), pages().length - 1));
  const page = computed(() => pages()[index()]!);
  const scrollTarget = computed<CodeScrollTarget | null>(() => {
    const request = target();
    const current = page();
    return request && request.line >= current.firstLine && request.line <= current.lastLine
      ? { line: request.line - current.firstLine + 1, revision: request.revision }
      : null;
  });
  const pager = computed<CodePager | undefined>(() => {
    if (pages().length <= 1) return undefined;
    const current = page();
    const at = index();
    return {
      firstLine: current.firstLine,
      lastLine: current.lastLine,
      onPrevious: at > 0 ? () => pageIndex.set(at - 1) : undefined,
      onNext: at < pages().length - 1 ? () => pageIndex.set(at + 1) : undefined,
    };
  });
  const showPreview = () => props.preview !== undefined && props.view() === "preview";
  // Keep a change on disk from reparsing the hidden preview until it is shown again.
  let shown = untracked(props.text);
  const previewText = computed(() => {
    if (showPreview()) shown = props.text();
    return shown;
  });
  const source = () => (
    // A new page starts at its top.
    <Each of={[String(page().start)]} key={(start: string) => start}>
      {() => (
        <FileCodeViewEditor
          code={props.text().slice(page().start, page().end)}
          path={props.path}
          scrollTarget={scrollTarget()}
        />
      )}
    </Each>
  );
  return (
    <View class="min-h-0 flex-1" testID="file-text-panel">
      <TextFileToolbar
        absolutePath={props.absolutePath}
        size={props.size()}
        lineCount={pages()[pages().length - 1]!.lastLine}
        // Pages split the source; the preview renders the whole document.
        pager={showPreview() ? undefined : pager()}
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
