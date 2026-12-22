// The file tab: stats the file, picks its panel (`resolveFilePanel`) and mounts it; the panel reads and
// shows its own loading. The tab target's file handle observes while the tab shows.
// While the host reconnects the tab waits for it and loads by itself; a file it has shown stays on
// screen, where the reader left it, with a quiet "Reconnecting…" mark.
import { cleanup, computed, effect, signal, untracked, View } from "nsh";
import { hostReadState, type HostReadState, type HostStore, useCore } from "../../../core";
import { useStoreSignal } from "../../../core/ext";
import { Button, StatusBadge, UiText } from "../../../ui";
import { canDownloadFiles, type SidePanelScope } from "../../../app";
import { FileHandle, type FileHandleSnapshot } from "../logic/file-handle";
import { formatFileSize } from "../../../core/ext/format";
import { buildAbsoluteExplorerPath, resolveFilePreviewReadTarget } from "../logic/paths";
import { hostFileSession } from "../state/file-session";
import { fileDownloader } from "./file-actions-menu";
import { Keyed } from "./keyed";
import { FilePanelLoading } from "./loading";
import { ImagePreview } from "./previews";
import { TextFilePanel, type FileLocation } from "./text-file";

/** The file tab's target: `{ kind: "file", path, lineStart?, lineEnd? }` (folder-relative or absolute path). */
export interface FileTarget {
  kind: "file";
  path: string;
  lineStart?: number;
  lineEnd?: number;
  [field: string]: unknown;
}

const CENTER_STATE = "flex-1 items-center justify-center gap-3 p-4";

const MARKDOWN_EXTENSIONS = ["md", "markdown"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg"];

type FilePanel = "markdown" | "image" | "source";

/**
 * The panel that opens a file, from the kind its stat reports (never its contents) and its extension: Markdown
 * for `md` text, Source for every other text file (HTML included), the image preview for the image types it
 * draws. Null for a binary file, and for an image the preview does not draw.
 */
function resolveFilePanel(path: string, kind: Extract<FileHandleSnapshot, { status: "ready" }>["kind"]): FilePanel | null {
  const name = path.trim().split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  if (kind === "text") return MARKDOWN_EXTENSIONS.includes(extension) ? "markdown" : "source";
  if (kind === "image" && IMAGE_EXTENSIONS.includes(extension)) return "image";
  return null;
}

/**
 * How a tab waits for its host, or null when it shows what it has. A file the tab has shown stays
 * through a reconnect, where the reader left it: its subscription survives the connection and reports
 * the file again once the host is back, and the panel updates in place.
 */
export function waitingForHost(state: HostReadState, file: FileHandleSnapshot["status"]): "connecting" | "offline" | null {
  if (state === "online" || file === "ready") return null;
  return state === "offline" ? "offline" : "connecting";
}

/**
 * The file tab. A retargeted preview tab gets a new handle for the new path; a later line target on
 * the same file only moves the view.
 */
export function FilePane(props: { scope: SidePanelScope; target: () => FileTarget; active: () => boolean }) {
  const core = useCore();
  const host = () => core.host(props.scope.hostId);
  // Both are names on the host: a trimmed one names a sibling.
  const root = props.scope.folder;
  const path = () => props.target().path;
  const revision = signal(0);

  // Each new line target is a navigation (navigationRevision).
  effect(() => {
    const target = props.target();
    if (target.lineStart) revision.set(untracked(revision) + 1);
  });

  const location = (): FileLocation => ({ path: path(), lineStart: props.target().lineStart, lineEnd: props.target().lineEnd });

  // What the pane shows: a handle per file, mounted again only for another file. The host's
  // connection does not remount it; it waits for the host.
  const paneKey = computed(() => {
    const target = path() ? resolveFilePreviewReadTarget({ path: path(), folderRoot: root }) : null;
    if (!target || !host()) return "missing";
    return `file:${target.cwd}\u0000${target.path}`;
  });

  return (
    <View class="min-h-0 flex-1 bg-surface0" testID="folder-file-pane">
      <Keyed value={paneKey()}>
        {(key) => {
          const current = untracked(host);
          const filePath = untracked(path);
          const target = filePath ? resolveFilePreviewReadTarget({ path: filePath, folderRoot: root }) : null;
          if (key === "missing" || !current || !target) {
            return (
              <View class={CENTER_STATE}>
                <UiText color="destructive-text" class="text-center" testID="file-pane-error">
                  {"File not found"}
                </UiText>
              </View>
            );
          }
          const absolutePath = buildAbsoluteExplorerPath({ folderRoot: root, entryPath: filePath });
          const handle = new FileHandle(hostFileSession(current), target, absolutePath);
          cleanup(() => handle.dispose());
          return (
            <HandleBody
              handle={handle}
              scope={props.scope}
              path={filePath}
              absolutePath={absolutePath}
              location={location}
              revision={revision}
              active={props.active}
              hostState={() => hostReadState(host())}
              host={current}
            />
          );
        }}
      </Keyed>
    </View>
  );
}

function HandleBody(props: {
  handle: FileHandle;
  /** The scope's host, which Download reads the file from. */
  host?: HostStore;
  scope: SidePanelScope;
  path: string;
  absolutePath: string;
  location: () => FileLocation;
  revision: () => number;
  active: () => boolean;
  hostState: () => HostReadState;
}) {
  const snapshot = useStoreSignal(props.handle);
  const online = () => props.hostState() === "online";
  // A hidden tab stops observing (retained-panel and app-visibility check), and so does
  // one waiting for its host to read a file it has not shown: the subscription starts once the host
  // is online, and one the tab has shown survives the reconnect.
  effect(() => props.handle.setObserving(props.active() && (online() || snapshot().status === "ready")));
  const waiting = computed(() => waitingForHost(props.hostState(), snapshot().status));
  const path = props.path;
  const panel = computed<FilePanel | null>(() => {
    const s = snapshot();
    return s.status === "ready" ? resolveFilePanel(path, s.kind) : null;
  });
  // The panel mounts again only when the file's state or its panel changes.
  const bodyKey = computed(() => {
    const wait = waiting();
    if (wait === "offline") return "offline";
    const s = snapshot().status;
    if (wait !== null || s === "loading") return "loading";
    if (s === "missing" || s === "error") return "failed";
    const id = panel();
    return id ? `panel:${id}` : "binary";
  });
  const failure = () => {
    const s = snapshot();
    return s.status === "error" ? s.error : "File not found";
  };
  const size = () => {
    const s = snapshot();
    return s.status === "ready" ? s.size : 0;
  };

  return (
    <View class="min-h-0 flex-1">
      <Keyed value={bodyKey()}>
        {(key) => {
          if (key === "offline") {
            return (
              <View class={CENTER_STATE} testID="file-pane-offline">
                <UiText color="foreground-muted" class="text-center">
                  {"Host is not connected"}
                </UiText>
              </View>
            );
          }
          if (key === "loading") return <FilePanelLoading />;
          if (key === "failed") {
            return (
              <View class={CENTER_STATE}>
                <UiText color="destructive-text" class="text-center" testID="file-pane-error">
                  {failure()}
                </UiText>
                <Button variant="outline" size="sm" testID="file-pane-retry" onPress={props.handle.retry}>
                  {"Retry"}
                </Button>
              </View>
            );
          }
          const current = untracked(panel);
          if (key === "binary" || !current) {
            // Download (outline, the download glyph) through the app's download service.
            const download = props.host ? fileDownloader(props.host, props.path, props.scope.folder) : undefined;
            return (
              <View class={CENTER_STATE} testID="file-binary">
                <UiText color="foreground-muted" class="text-center">
                  {"Binary preview unavailable"}
                </UiText>
                <UiText color="foreground-muted" class="text-center">
                  {formatFileSize(size())}
                </UiText>
                {download && canDownloadFiles() ? (
                  <Button variant="outline" leftIcon="download" testID="file-download" onPress={download}>
                    {"Download"}
                  </Button>
                ) : null}
              </View>
            );
          }
          // One panel mount: the image preview, or the text panel (Markdown previews).
          if (current === "image") return <ImagePreview file={props.handle.file} />;
          return (
            <TextFilePanel
              scope={props.scope}
              file={props.handle.file}
              absolutePath={props.absolutePath}
              location={props.location}
              revision={props.revision}
              active={props.active}
              preview={current === "markdown" ? "markdown" : undefined}
            />
          );
        }}
      </Keyed>
      <If when={!online() && waiting() === null}>
        <ReconnectingBadge />
      </If>
    </View>
  );
}

/** A quiet mark over a file the tab keeps on screen while its host reconnects. */
function ReconnectingBadge() {
  return (
    <View class="pointer-events-none absolute bottom-3 right-3" testID="file-pane-reconnecting">
      <StatusBadge label="Reconnecting…" />
    </View>
  );
}
