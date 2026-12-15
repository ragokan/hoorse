// The Files filter's matches (debounced 120 ms, up to 100), files and folders with their parent
// folder under the name.
// The search runs while the host is online (a reconnecting host refuses it) and again once the host is
// back; while it is away the filter says so.
import { cleanup, computed, effect, List, signal, untracked, View } from "nsh";
import { hostReadState, useCore, type HostReadState } from "../../../core";
import { Button, ContextMenu, FileIcon, Pressable, Spinner, UiText, cx } from "../../../ui";
import { addFileToChat, canAddToChat, type SidePanelScope } from "../../../app";
import { findEntries, type FoundEntry } from "../state/host-actions";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { folderRelativeActionPath } from "../logic/paths";
import { isHiddenExplorerPath } from "../logic/tree";
import { FILE_ACTIONS_MENU_WIDTH, FileActionMenuItems, fileActions, folderFileActions } from "./file-actions-menu";
import { FOLDER_TREE_ICON_SIZE, TREE_NAME_CLASS, TREE_ROW_CLASS, TreeChevron, treeRowPaddingLeft } from "./tree-primitives";

const FILTER_RESULT_LIMIT = 100;
export const PARTIAL_SEARCH_NOTE = "Search skips files that Git ignores.";
const DEBOUNCE_MS = 120;

type SearchState =
  | { status: "pending"; query: string }
  | { status: "done"; query: string; entries: FoundEntry[] }
  | { status: "error"; query: string; message: string };

type FilterStatus = { kind: "offline" } | { kind: "failed"; message: string } | { kind: "searching" } | { kind: "empty" };

/** What the filter shows instead of results, or null when it has results to list. */
export function resolveFilterStatus(input: {
  hostState: HostReadState;
  hasEntries: boolean;
  /** The failure of the search for the text in the field. */
  failure: string | null;
  /** The search for the text in the field has answered. */
  settled: boolean;
}): FilterStatus | null {
  // While the host is away a failure shows the connection; the search runs again once it is back.
  if (input.hostState === "offline" && (input.failure !== null || !input.hasEntries)) return { kind: "offline" };
  if (input.hostState === "online" && input.failure !== null) return { kind: "failed", message: input.failure };
  if (input.hasEntries) return null;
  return input.hostState === "online" && input.settled ? { kind: "empty" } : { kind: "searching" };
}

export function FileFilterResults(props: {
  scope: SidePanelScope;
  query: string;
  showHiddenFiles: boolean;
  onOpenFile: (path: string) => void;
  onOpenDirectory: (path: string) => void;
}) {
  const core = useCore();
  const host = () => core.host(props.scope.hostId);
  const hostState = computed(() => hostReadState(host()));
  const online = () => hostState() === "online";
  const debounced = signal("");
  const search = signal<SearchState>({ status: "pending", query: "" });
  const attempt = signal(0);

  effect(() => {
    const query = props.query;
    const timer = setTimeout(() => debounced.set(query), DEBOUNCE_MS);
    cleanup(() => clearTimeout(timer));
  });

  effect(() => {
    const query = debounced();
    attempt();
    const current = host();
    // A reconnecting client refuses the search; it runs once the host is back.
    if (!query || query !== untracked(() => props.query) || !current || !online()) return;
    let cancelled = false;
    // The results of an earlier search for the same text stay while a new one runs (a search again
    // after the host came back).
    const previous = untracked(search);
    if (previous.status !== "done" || previous.query !== query) search.set({ status: "pending", query });
    findEntries(current, props.scope.folder, query, { limit: FILTER_RESULT_LIMIT, includeDirectories: true })
      .then((entries) => {
        if (!cancelled) search.set({ status: "done", query, entries });
      })
      .catch((error: unknown) => {
        if (!cancelled) search.set({ status: "error", query, message: error instanceof Error ? error.message : String(error) });
      });
    cleanup(() => {
      cancelled = true;
    });
  });

  const data = () => {
    const s = search();
    return s.status === "done" && s.query === debounced() ? s.entries : undefined;
  };
  // Hidden entries are filtered out while Show hidden files is off.
  const entries = () =>
    data()?.filter(
      ({ path }) => folderRelativeActionPath(path, props.scope.folder) === path && (props.showHiddenFiles || !isHiddenExplorerPath(path)),
    );
  const atLimit = () => data()?.length === FILTER_RESULT_LIMIT;
  const coverageNote = () =>
    atLimit() ? `Search reached the ${FILTER_RESULT_LIMIT}-match limit. Refine the filter. ${PARTIAL_SEARCH_NOTE}` : PARTIAL_SEARCH_NOTE;
  const current = () => debounced() === props.query;
  const status = computed(() => {
    const s = search();
    return resolveFilterStatus({
      hostState: hostState(),
      hasEntries: Boolean(entries()?.length),
      failure: s.status === "error" && current() ? s.message : null,
      settled: current() && s.status !== "pending" && data() !== undefined,
    });
  });

  return (
    <If
      when={status()}
      else={
        <List
          each={entries() ?? []}
          keyExtractor={(entry) => entry.path}
          estimatedItemSize={44}
          class="min-h-0 flex-1"
          testID="files-filter-results"
          keyboardShouldPersistTaps="handled"
          header={
            <UiText size="sm" color="foreground-muted" class="px-3 py-2">
              {coverageNote()}
            </UiText>
          }
        >
          {(item) => <FilterResultRow scope={props.scope} item={item} onOpenFile={props.onOpenFile} onOpenDirectory={props.onOpenDirectory} />}
        </List>
      }
    >
      <FilterStatusView status={status()!} coverageNote={coverageNote()} onRetry={() => attempt.set(attempt() + 1)} />
    </If>
  );
}

function FilterStatusView(props: { status: FilterStatus; coverageNote: string; onRetry: () => void }) {
  const kind = () => props.status.kind;
  return (
    <If
      when={kind() === "offline"}
      else={
        <If
          when={kind() === "failed"}
          else={
            <View class="flex-1 items-center justify-center gap-2 p-4" testID="files-filter-state">
              <If when={kind() === "searching"}>
                <Spinner size="small" color="foreground-muted" />
              </If>
              <UiText size="sm" color="foreground-muted">
                {kind() === "searching" ? "Searching files…" : "No matching files or folders"}
              </UiText>
              <If when={kind() === "empty"}>
                <UiText size="sm" color="foreground-muted" class="text-center">
                  {props.coverageNote}
                </UiText>
              </If>
            </View>
          }
        >
          <View class="flex-1 items-center justify-center gap-2 p-4" testID="files-filter-error">
            <UiText color="destructive-text" class="text-center">
              {(props.status as { message?: string }).message}
            </UiText>
            <Button variant="outline" size="sm" onPress={props.onRetry}>
              Retry
            </Button>
          </View>
        </If>
      }
    >
      <View class="flex-1 items-center justify-center gap-2 p-4" testID="files-filter-offline">
        <UiText size="sm" color="foreground-muted" class="text-center">
          {"Host is not connected"}
        </UiText>
      </View>
    </If>
  );
}

function FilterResultRow(props: {
  scope: SidePanelScope;
  item: () => FoundEntry;
  onOpenFile: (path: string) => void;
  onOpenDirectory: (path: string) => void;
}) {
  const core = useCore();
  const separator = () => props.item().path.lastIndexOf("/");
  const name = () => props.item().path.slice(separator() + 1);
  const parent = () => (separator() < 0 ? "" : props.item().path.slice(0, separator()));
  const isDirectory = () => props.item().kind === "directory";
  const open = () => (isDirectory() ? props.onOpenDirectory(props.item().path) : props.onOpenFile(props.item().path));
  const items = () => {
    const item = props.item();
    const scope = props.scope;
    return fileActions({
      ...folderFileActions(scope, item.path, { kind: item.kind, host: core.host(scope.hostId) }),
      fileKind: item.kind,
      onOpenFile: open,
      // Add to chat goes to the session showing this folder (FolderAddToChat); with none, no item.
      onAddToChat: canAddToChat(scope) ? () => void addFileToChat(scope, item.path) : undefined,
    });
  };
  return (
    <ContextMenu items={<FileActionMenuItems actions={items()} testIDPrefix="files-filter" />} width={FILE_ACTIONS_MENU_WIDTH}>
      <Pressable
        highlight="sidebar"
        focusRing="inside"
        class={cx("group gap-2", TREE_ROW_CLASS, "justify-start")}
        style={{ paddingLeft: treeRowPaddingLeft(0) }}
        role="button"
        accessibilityLabel={showHiddenCharacters(props.item().path)}
        testID={`files-filter-result-${props.item().path}`}
        onPress={open}
      >
        <If when={isDirectory()} else={<FileIcon fileName={name()} size={FOLDER_TREE_ICON_SIZE} />}>
          <TreeChevron expanded={false} />
        </If>
        <View class="min-w-0 flex-1">
          <UiText numberOfLines={1} class={TREE_NAME_CLASS}>
            {showHiddenCharacters(name())}
          </UiText>
          <If when={parent()}>
            <UiText size="sm" color="foreground-muted" numberOfLines={1} style={{ textOverflow: "ellipsis-start" }}>
              {showHiddenCharacters(parent())}
            </UiText>
          </If>
        </View>
      </Pressable>
    </ContextMenu>
  );
}
