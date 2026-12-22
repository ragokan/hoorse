// The Files tab. A
// toolbar (hidden files, refresh), the filter field, then the tree of the folder (NSH's Tree: single click opens
// a file in the preview tab or toggles a directory, Return opens the selected file, the arrow keys move; right click
// opens the file actions) or the filter's results. Files only reads: folders list first, then by name. Listings come from the host
// through state/explorer.ts, and are listed again when the host reports a change in them. While the
// host is away a folder it has not listed waits for it and lists by itself once it is back; a tree it
// has listed stays.
import { cleanup, computed, effect, untracked, View, signal } from "nsh";
import { Tree, type TreeItem, type TreeRef } from "nsh/base";
import { hostReadState, useCore } from "../../../core";
import { BookTextProvider, ContextMenu, FileIcon, Icon, Pressable, SearchField, type SearchFieldHandle, Spinner, toast, ToastHost, UiText, cx, type ColorToken, type IconName } from "../../../ui";
import { addFileToChat, canAddToChat, directoryEditorOpener, isNative, sidePanelPresentation, sidePanelShowing, type SidePanelScope } from "../../../app";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { releaseFilterKeyboard } from "../logic/filter-keyboard";
import { escapeExplorerPath } from "../logic/paths";
import {
  flattenExplorerTree,
  isExplorerPathWithin,
  isHiddenExplorerPath,
  loadExplorerReveal,
  reconcileRestoredExpandedPaths,
  refreshExplorerDirectories,
  restoreExpandedDirectories,
  setExpandedDirectoryPath,
  showHiddenFilesAndRestoreExpandedDirectories,
  DIRECTORY_LISTING_INVALIDATED,
  type ExplorerDirectory,
  type ExplorerEntry,
  type ExplorerTreeRow,
} from "../logic/tree";
import {
  consumeRevealRequest,
  expandedPathsFor,
  explorerKey,
  explorerPrefs,
  explorerState,
  invalidateDirectoryListings,
  loadExplorerPrefs,
  requestDirectoryListing,
  revealRequest,
  selectExplorerEntry,
  setExpandedPathsForFolder,
  toggleExplorerShowHiddenFiles,
} from "../state/explorer";
import { createFolderFileDragPayload } from "../../composer/folder-drag";
import { FILE_ACTIONS_MENU_WIDTH, FileActionMenuItems, fileActions, folderFileActions } from "./file-actions-menu";
import { FileFilterResults } from "./filter-results";
import {
  DirectoryChevronIcon,
  FOLDER_TREE_ICON_SIZE,
  PaneContentToolbar,
  paneContentToolbarIconSize,
  paneContentToolbarTrailingPadding,
  ToolbarButton,
  ToolbarControls,
  TREE_NAME_CLASS,
  TREE_ROW_CLASS,
  TreeIndentGuides,
  treeRowPaddingLeft,
} from "./tree-primitives";

/**
 * The explorer's two toolbar buttons sit 1 pt apart (`gap-px`): each takes 8 pt on its free outer side
 * and above/below, none toward its neighbour, so their press areas never overlap and each stays at
 * least 28 pt wide on the Mac's 20 pt frame (20 + 8).
 */
export function explorerToolbarHitSlop(side: "left" | "right") {
  return side === "left" ? { top: 8, bottom: 8, left: 8, right: 0 } : { top: 8, bottom: 8, left: 0, right: 8 };
}

const EMPTY_DIRECTORIES: ReadonlyMap<string, ExplorerDirectory> = new Map();

function trimSlashes(path: string): string {
  return path.replace(/(.)\/+$/, "$1");
}

/** A changed directory as the explorer keys it ("." for the root), or null outside the folder. */
function explorerDirectory(directory: string, folder: string): string | null {
  const root = trimSlashes(folder);
  const path = trimSlashes(directory).replace(/^\.\/+/, "");
  if (!path || path === "." || path === root) return ".";
  if (!path.startsWith("/")) return path;
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
}

export interface FileExplorerPaneProps {
  scope: SidePanelScope;
  /** The Files tab is the one showing (reactive). */
  active: () => boolean;
  /** Opens a file (folder-relative path) in the preview tab. */
  onOpenFile: (path: string) => void;
}

const CENTER_STATE = "flex-1 items-center justify-center gap-2 p-4";

export function FileExplorerPane(props: FileExplorerPaneProps) {
  const core = useCore();
  const scope = props.scope;
  const key = explorerKey(scope);
  const hasFolderScope = Boolean(scope.folder.trim());
  const host = () => core.host(scope.hostId);
  const read = (path: string) => requestDirectoryListing(untracked(host), scope, path);
  // An open folder the host can't read closes with a toast, and the rest of the tree stays. A host that is away keeps
  // it open: the Refresh on its return reads it.
  const list = async (path: string) => {
    const result = await read(path);
    if (result === null && path !== "." && untracked(online) && untracked(expandedPaths).has(path)) {
      handleCollapseDirectory(path);
      toast.error(`Could not open the folder ${showHiddenCharacters(path)}`);
    }
    return result;
  };

  const state = () => explorerState(key);
  const directories = () => state()?.directories ?? EMPTY_DIRECTORIES;
  const error = () => state()?.lastError ?? null;
  const selectedEntryPath = () => state()?.selectedEntryPath ?? null;
  const expandedPaths = computed(() => expandedPathsFor(key));
  const showHiddenFiles = () => explorerPrefs().showHiddenFiles;
  const filter = signal("");
  const refreshing = signal(false);
  let treeRef: TreeRef | undefined;

  const isDirectoryLoading = (path: string) => {
    const s = state();
    return Boolean(s?.isLoading && s.pendingRequest?.mode === "list" && s.pendingRequest.path === path);
  };
  const hostState = computed(() => hostReadState(host()));
  const online = () => hostState() === "online";
  // Until the host is back, a folder it has not listed, or a listing that failed, shows the
  // connection; the tree it already listed stays.
  const waitingForHost = () => !online() && (error() !== null || !directories().has("."));
  const paneError = () => (waitingForHost() ? null : error());
  const hostNotConnected = () => waitingForHost() && hostState() === "offline";
  const showInitialLoading = () => {
    if (waitingForHost()) return hostState() === "connecting";
    const s = state();
    if (directories().has(".")) return false;
    return Boolean(s?.isLoading && s.pendingRequest?.mode === "list" && s.pendingRequest.path === ".");
  };

  const rows = computed<ExplorerTreeRow[]>(() =>
    flattenExplorerTree({ directories: directories(), expandedPaths: expandedPaths(), showHiddenFiles: showHiddenFiles() }),
  );

  // The tree's items: the rows nested by depth. A folder with no rows under it (collapsed, or not listed yet) is an
  // expandable item with no children; expanding it lists it.
  const treeItems = computed<TreeItem[]>(() => {
    const top: TreeItem[] = [];
    const stack: { depth: number; children: TreeItem[] }[] = [{ depth: -1, children: top }];
    for (const row of rows()) {
      while (stack[stack.length - 1]!.depth >= row.depth) stack.pop();
      const item: TreeItem = { id: row.entry.path, label: showHiddenCharacters(row.entry.name) };
      if (row.entry.kind === "directory") {
        item.expandable = true;
        item.children = [];
      }
      stack[stack.length - 1]!.children.push(item);
      if (item.children) stack.push({ depth: row.depth, children: item.children });
    }
    return top;
  });
  const rowByPath = computed(() => new Map(rows().map((row, index) => [row.entry.path, { entry: row.entry, depth: row.depth, index }])));
  const expandedList = computed(() => [...expandedPaths()]);

  // The host's changes in this folder (its own edits, and files appearing, changing or vanishing on
  // disk) list the loaded directories they touch again.
  effect(() => {
    const current = host();
    if (!current || !hasFolderScope) return;
    const root = trimSlashes(scope.folder);
    const off = current.files.onTreeChange((change) => {
      if (trimSlashes(change.cwd) !== root) return;
      const loaded = untracked(directories);
      for (const directory of new Set(change.directories.map((path) => explorerDirectory(path, root)))) {
        if (directory && loaded.has(directory)) void list(directory);
      }
    });
    cleanup(off);
  });

  // initializeExplorer: list the root, then the persisted expanded directories (up to depth 5).
  let initialized = false;
  async function initializeExplorer() {
    if (!hasFolderScope || initialized) return;
    initialized = true;
    await loadExplorerPrefs();
    const persistedExpandedPaths = expandedPathsFor(key);
    const showHidden = explorerPrefs().showHiddenFiles;
    const rootDirectory = await list(".");
    if (rootDirectory === DIRECTORY_LISTING_INVALIDATED) return;
    if (!rootDirectory) {
      initialized = false;
      return;
    }
    const restoredPaths = await restoreExpandedDirectories({
      rootDirectory,
      persistedExpandedPaths,
      showHiddenFiles: showHidden,
      requestDirectoryListing: list,
    });
    const hiddenPersistedPaths = showHidden ? [] : Array.from(persistedExpandedPaths).filter(isHiddenExplorerPath);
    const restoredWithHidden = restoredPaths === DIRECTORY_LISTING_INVALIDATED ? DIRECTORY_LISTING_INVALIDATED : [...restoredPaths, ...hiddenPersistedPaths];
    setExpandedPathsForFolder(key, (current) =>
      reconcileRestoredExpandedPaths({
        persistedExpandedPaths,
        currentExpandedPaths: new Set(current),
        restoredExpandedPaths: restoredWithHidden,
      }),
    );
  }

  const setDirectoryExpanded = (path: string, expanded: boolean) => {
    setExpandedPathsForFolder(key, (current) => setExpandedDirectoryPath({ currentExpandedPaths: current, directoryPath: path, expanded }));
    if (expanded && !directories().has(path)) void list(path);
  };
  const toggleDirectory = (entry: ExplorerEntry) => setDirectoryExpanded(entry.path, !expandedPaths().has(entry.path));

  const handleSelectEntry = (entry: ExplorerEntry) => {
    if (hasFolderScope) selectExplorerEntry(scope, entry.path);
  };
  // Every file this pane opens goes through here: tree rows and filter results (releaseFilterKeyboard).
  let filterField: SearchFieldHandle | undefined;
  const openPaneFile = (path: string) => {
    releaseFilterKeyboard(filterField);
    props.onOpenFile(path);
  };
  const handleOpenFile = (entry: ExplorerEntry) => {
    if (hasFolderScope) openPaneFile(entry.path);
  };
  const handleEntryPress = (entry: ExplorerEntry) => {
    handleSelectEntry(entry);
    if (entry.kind === "directory") {
      toggleDirectory(entry);
      return;
    }
    handleOpenFile(entry);
  };
  const handleCollapseDirectory = (path: string) => {
    setExpandedPathsForFolder(key, (current) => current.filter((expanded) => !isExplorerPathWithin(expanded, path)));
  };

  const clearFilter = () => filter.set("");
  const handleToggleHiddenFiles = () => {
    const willShow = !explorerPrefs().showHiddenFiles;
    const rootDirectory = directories().get(".");
    if (!willShow || !rootDirectory) {
      toggleExplorerShowHiddenFiles();
      return;
    }
    const persistedExpandedPaths = expandedPaths();
    void showHiddenFilesAndRestoreExpandedDirectories({
      rootDirectory,
      persistedExpandedPaths,
      showHiddenFiles: toggleExplorerShowHiddenFiles,
      requestDirectoryListing: list,
    }).then((restoredPaths) => {
      setExpandedPathsForFolder(key, (current) =>
        reconcileRestoredExpandedPaths({ persistedExpandedPaths, currentExpandedPaths: new Set(current), restoredExpandedPaths: restoredPaths }),
      );
    });
  };

  const handleRefresh = () => {
    if (!hasFolderScope || refreshing()) return;
    refreshing.set(true);
    void refreshExplorerDirectories({
      expandedPaths: expandedPaths(),
      showHiddenFiles: explorerPrefs().showHiddenFiles,
      requestDirectoryListing: list,
      invalidateDirectoryListings: (retained) => invalidateDirectoryListings(scope, retained),
    }).finally(() => refreshing.set(false));
  };

  // Files sees no change on its own: it reads a folder when it opens and on Refresh. A new
  // connection (`host.connectionEpoch()`) means the app
  // was away from the host, as after a stay in the background, and anything written meanwhile is
  // missing; so is what a refresh that failed meanwhile would have shown. Once the host is back on a
  // new connection, read again as Refresh does. A hidden pane reads nothing: it reads once it shows
  // again. A folder this pane has not listed yet is listed here as soon as the host is online (a
  // reconnecting host refuses the listing), and that read counts. A first listing that failed runs
  // again on the next connection.
  /** The connection the folder was last read on as a whole, by its first listing or a refresh. */
  let readEpoch = 0;
  effect(() => {
    const isOnline = online();
    const isActive = props.active();
    const epoch = host()?.connectionEpoch() ?? 0;
    untracked(() => {
      if (!isOnline) return;
      if (!initialized) {
        readEpoch = epoch;
        void initializeExplorer();
        return;
      }
      if (!isActive || readEpoch === epoch) return;
      readEpoch = epoch;
      handleRefresh();
    });
  });

  const handleRetry = () => void list(".");
  const handleBackFromError = () => {
    selectExplorerEntry(scope, null);
    void list(".");
  };

  // useExplorerReveal: a reveal request for this folder lists the entry's ancestors, expands them,
  // selects the entry and scrolls it to the middle.
  effect(() => {
    const request = revealRequest(key);
    if (!request || !props.active() || !hasFolderScope) return;
    untracked(() => {
      const isCurrent = () => revealRequest(key) === request;
      void (async () => {
        const ancestors = await loadExplorerReveal({ ...request, isCurrent, requestDirectoryListing: read });
        if (!isCurrent()) return;
        if (!ancestors) {
          toast.error("Could not find the entry in Files");
          consumeRevealRequest(key, request);
          return;
        }
        clearFilter();
        if (isHiddenExplorerPath(request.path) && !explorerPrefs().showHiddenFiles) toggleExplorerShowHiddenFiles();
        setExpandedPathsForFolder(key, (current) => Array.from(new Set([...current, ...ancestors])));
        selectExplorerEntry(scope, request.path === "." ? null : request.path);
        if (request.path !== ".") {
          await Promise.resolve();
          if (rowByPath().has(request.path)) treeRef?.revealItem(request.path);
        }
        consumeRevealRequest(key, request);
      })();
    });
  });

  const emptyLabel = () => (showHiddenFiles() ? "No files" : "No visible files");
  const showBackFromError = () => Boolean(paneError() && selectedEntryPath());

  if (!hasFolderScope) {
    return (
      <View class={CENTER_STATE}>
        <UiText color="destructive-text" class="text-center">
          {"Folder is unavailable"}
        </UiText>
      </View>
    );
  }

  const errorView = () => (
    <View class={CENTER_STATE} testID="files-error">
      <UiText color="destructive-text" class="text-center">
        {paneError()}
      </UiText>
      <View class="flex-row items-center gap-2">
        <If when={showBackFromError()}>
          <Pressable class="rounded-(--radius-control) border border-border px-3 py-1" accessibilityLabel="Back" onPress={handleBackFromError}>
            <UiText color="foreground-muted" weight="semibold">
              {"Back"}
            </UiText>
          </Pressable>
        </If>
        <Pressable class="rounded-(--radius-control) border border-border px-3 py-1" accessibilityLabel="Retry" testID="files-retry" onPress={handleRetry}>
          <UiText color="foreground-muted" weight="semibold">
            {"Retry"}
          </UiText>
        </Pressable>
      </View>
    </View>
  );

  const loadingView = () => (
    <View class={CENTER_STATE} testID="files-loading">
      <Spinner size="small" color="foreground-muted" />
      <UiText color="foreground-muted">{"Loading files..."}</UiText>
    </View>
  );

  const offlineView = () => (
    <View class={CENTER_STATE} testID="files-host-offline">
      <UiText color="foreground-muted" class="text-center">
        {"Host is not connected"}
      </UiText>
    </View>
  );

  /** In the phone sheet the filter and the two buttons share one row (36 pt instead of two rows at 44 and 60). */
  const sheet = () => sidePanelPresentation() === "sheet";
  const SHEET_TOOL_FRAME = 32;
  const SHEET_TOOL_SLOP = { top: 6, bottom: 6, left: 2, right: 2 };
  const toolbarControls = () => (
    <ToolbarControls>
      <ToolbarButton
        label={showHiddenFiles() ? "Hide hidden files" : "Show hidden files"}
        icon={showHiddenFiles() ? "eye" : "eye-off"}
        selected={!showHiddenFiles()}
        hitSlop={sheet() ? SHEET_TOOL_SLOP : explorerToolbarHitSlop("left")}
        frame={sheet() ? SHEET_TOOL_FRAME : undefined}
        testID="files-hidden-toggle"
        onPress={handleToggleHiddenFiles}
      />
      <ToolbarButton
        label={refreshing() ? "Refreshing files" : "Refresh files"}
        icon="rotate-cw"
        disabled={refreshing()}
        hitSlop={sheet() ? SHEET_TOOL_SLOP : explorerToolbarHitSlop("right")}
        frame={sheet() ? SHEET_TOOL_FRAME : undefined}
        testID="files-refresh"
        onPress={handleRefresh}
      >
        <View class="h-4 w-4 items-center justify-center">
          <If when={refreshing()} else={<IconGlyph name="rotate-cw" size={paneContentToolbarIconSize()} />}>
            <Spinner size={paneContentToolbarIconSize()} color="foreground-muted" />
          </If>
        </View>
      </ToolbarButton>
    </ToolbarControls>
  );
  const tree = () => (
    <View class="relative min-w-0 flex-1">
      <If when={!sheet()}>
        <PaneContentToolbar
          class="flex-row items-center justify-end bg-surface-sidebar"
          style={{ paddingRight: paneContentToolbarTrailingPadding("glyph") }}
          testID="files-pane-header"
        >
          {toolbarControls()}
        </PaneContentToolbar>
      </If>
      <View class={sheet() ? "flex-row items-center gap-1 py-1.5 pl-3 pr-1" : "flex-row px-3 py-2"} testID={sheet() ? "files-pane-header" : undefined}>
        <SearchField
          value={filter()}
          onChange={(value) => filter.set(value)}
          placeholder="Filter files and folders"
          clearAccessibilityLabel="Clear file filter"
          ref={(handle) => (filterField = handle)}
          testID="files-filter"
          clearTestID="files-filter-clear"
        />
        <If when={sheet()}>{toolbarControls()}</If>
      </View>      <If
        when={filter().trim() && props.active()}
        else={
          <View class="min-h-0 flex-1" testID="files-tree-area">
            <If
              when={rows().length > 0}
              else={
                <View class={CENTER_STATE}>
                  <UiText color="foreground-muted" class="text-center">
                    {emptyLabel()}
                  </UiText>
                </View>
              }
            >
              <Tree
                ref={(node) => (treeRef = node)}
                items={treeItems()}
                expanded={expandedList()}
                selected={selectedEntryPath()}
                itemClass={TREE_ITEM_CLASS}
                listStyle={TREE_LIST_STYLE}
                class="min-h-0 flex-1"
                onSelectedChange={({ selected }) => {
                  const row = rowByPath().get(selected);
                  if (row) handleSelectEntry(row.entry);
                }}
                onExpand={({ id }) => setDirectoryExpanded(id, true)}
                onCollapse={({ id }) => setDirectoryExpanded(id, false)}
                onAction={({ id }) => {
                  const row = rowByPath().get(id);
                  if (row?.entry.kind === "file") handleOpenFile(row.entry);
                }}
                renderItem={(value) => {
                  const row = () => rowByPath().get(value.id);
                  return (
                    <If when={row()}>
                      {(current) => (
                        <TreeRowItem
                          scope={scope}
                          entry={current().entry}
                          depth={value.depth}
                          index={current().index}
                          isExpanded={current().entry.kind === "directory" && expandedPaths().has(current().entry.path)}
                          loading={current().entry.kind === "directory" && isDirectoryLoading(current().entry.path)}
                          shown={props.active() && sidePanelShowing(scope)}
                          onEntryPress={handleEntryPress}
                          onSelectEntry={handleSelectEntry}
                          onCollapseDirectory={handleCollapseDirectory}
                        />
                      )}
                    </If>
                  );
                }}
                testID="file-explorer-tree-scroll"
              />
            </If>
          </View>
        }
      >
        <FileFilterResults
          scope={scope}
          query={filter().trim()}
          showHiddenFiles={showHiddenFiles()}
          onOpenFile={openPaneFile}
          onOpenDirectory={(path) => {
            // revealInFiles(scope, path, true) from the Files tab itself.
            clearFilter();
            selectExplorerEntry(scope, path);
            void loadExplorerReveal({ path, expand: true, requestDirectoryListing: read, isCurrent: () => true }).then((ancestors) => {
              if (!ancestors) {
                toast.error("Could not find the entry in Files");
                return;
              }
              setExpandedPathsForFolder(key, (current) => Array.from(new Set([...current, ...ancestors])));
            });
          }}
        />
      </If>
    </View>
  );

  return (
    <BookTextProvider>
    <View class="flex-1" testID="file-explorer-pane">
      <If
        when={hostNotConnected()}
        else={
          <If when={paneError()} else={<If when={showInitialLoading()} else={tree()}>{loadingView()}</If>}>
            {errorView()}
          </If>
        }
      >
        {offlineView()}
      </If>
      {/* The phone's sheet covers the shell's toasts, so the pane shows them itself. */}
      <If when={sheet()}>
        <ToastHost />
      </If>
    </View>
    </BookTextProvider>
  );
}

function IconGlyph(props: { name: IconName; size?: number; color?: ColorToken }) {
  return <Icon name={props.name} size={props.size ?? 14} color={props.color ?? "foreground-muted"} />;
}

/** The row's fill while hovered, pressed or selected (a Pressable's `highlight="sidebar"`) and the keyboard's ring. `group` lets the name follow the hover. */
const TREE_ITEM_CLASS =
  "group hover:bg-surface-sidebar-hover active:bg-surface-sidebar-hover selected:bg-surface-sidebar-hover focus-visible:outline-2 focus-visible:outline-accent-bright focus-visible:-outline-offset-2";
/** One stable object (a fresh style per render rebuilds the list). */
const TREE_LIST_STYLE = { paddingTop: 8, paddingBottom: 16 };

interface TreeRowItemProps {
  scope: SidePanelScope;
  entry: ExplorerEntry;
  depth: number;
  /** The row's place in the flattened tree (its test id). */
  index: number;
  isExpanded: boolean;
  loading: boolean;
  /** The tab is the active one and the panel is shown. */
  shown: boolean;
  onEntryPress: (entry: ExplorerEntry) => void;
  /** A press on a file row selects and opens it (the tree's own press would only select it); a folder's is the tree's: it selects and expands or collapses. */
  onSelectEntry: (entry: ExplorerEntry) => void;
  onCollapseDirectory: (path: string) => void;
}

function TreeRowItem(props: TreeRowItemProps) {
  const core = useCore();
  const entry = () => props.entry;
  const depth = () => props.depth;
  const isDirectory = () => entry().kind === "directory";
  const testID = () => `file-explorer-row-${props.index}`;
  // The drag carries the file to the session, which delivers it through its drop sink. Touch keeps the Add to chat menu.
  // Hiding the panel (or switching tab) mid-drag must end the drag: a hidden row gets no release, so NSH would never
  // end it. A row that stops being a source (no dragValue) ends its drag, and nothing is dropped.
  const canDragFolderFile = () => props.shown && !isNative && entry().kind === "file" && canAddToChat(props.scope);
  const items = () => {
    const current = entry();
    // Add to chat goes to the session showing this folder (FolderAddToChat); with none, no item.
    const scope = props.scope;
    // A folder opens in Zed.
    const openInZed = current.kind === "directory" ? directoryEditorOpener(scope) : null;
    return fileActions({
      ...folderFileActions(props.scope, current.path, { kind: current.kind, inTree: true, host: core.host(scope.hostId) }),
      fileKind: current.kind,
      onOpenFile: current.kind === "directory" ? undefined : () => props.onEntryPress(current),
      onOpenInZed: openInZed ? () => openInZed(escapeExplorerPath(current.path)) : undefined,
      onCollapseFolder: current.kind === "directory" && props.isExpanded ? () => props.onCollapseDirectory(current.path) : undefined,
      onAddToChat: canAddToChat(scope) ? () => void addFileToChat(scope, current.path) : undefined,
    });
  };
  return (
    <ContextMenu
      items={<FileActionMenuItems actions={items()} testIDPrefix={testID()} />}
      width={FILE_ACTIONS_MENU_WIDTH}
      onOpenChange={(open) => {
        if (open) props.onSelectEntry(entry());
      }}
      testID={`${testID()}-context-menu`}
    >
      <View
        class="min-w-0"
        dragValue={
          canDragFolderFile()
            ? createFolderFileDragPayload({ serverId: props.scope.hostId, folderId: props.scope.folder, path: entry().path })
            : undefined
        }
        dragPreview={
          <View class="flex-row items-center gap-1.5 rounded-(--radius-small) border border-border bg-surface2 px-2 py-1" testID="tree-drag-preview">
            <FileIcon fileName={entry().name} size={14} />
            <UiText size="sm">{entry().name}</UiText>
          </View>
        }
      >
        <View
          class={TREE_ROW_CLASS}
          style={{ paddingLeft: treeRowPaddingLeft(depth()) }}
          testID={testID()}
          onPress={isDirectory() ? undefined : () => props.onEntryPress(entry())}
        >
          <TreeIndentGuides depth={depth()} />
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <View class="shrink-0 items-center justify-center" style={{ width: FOLDER_TREE_ICON_SIZE, height: FOLDER_TREE_ICON_SIZE }}>
              <If when={isDirectory()} else={<FileIcon fileName={entry().name} size={FOLDER_TREE_ICON_SIZE} />}>
                <DirectoryChevronIcon loading={props.loading} expanded={props.isExpanded} />
              </If>
            </View>
            <UiText class={cx("flex-1", TREE_NAME_CLASS)} numberOfLines={1} testID={`${testID()}-name`}>
              {showHiddenCharacters(entry().name)}
            </UiText>
          </View>
        </View>
      </View>
    </ContextMenu>
  );
}
