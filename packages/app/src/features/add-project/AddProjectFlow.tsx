// The Add project flow: a page stack in a 640 pt panel 48 pt from the top over a 50 % black
// backdrop. It covers the pages, rows, states, keys and styles, and the host component
// handles one request at a time.
//
// Pages: Choose host → Add project (Search for directory, Browse, New directory)
// → Search for directory | Choose parent directory → Name directory.
// Up / Down move the selection (wrapping, past disabled rows), Return picks, Escape goes
// back a page (closes on the first), a press on the backdrop closes.
import { cleanup, computed, effect, keymap, List, type ListRef, signal, untracked, View } from "nsh";
import { BackHandler } from "nsh/mobile";
import { isAndroid, isCompact, isDesktop, isNative, useOverlayKeys, usePageShown } from "../../app";
import {
  buildAddProjectMethods,
  buildProjectPickerOptions,
  describeDirectory,
  directoryNameError,
  filterAddProjectHosts,
  hostReadState,
  joinDirectoryPath,
  shortenPath,
  useCore,
  type AddProjectMethodId,
  type HostStore,
} from "../../core";
import { BareInput, BookTextProvider, BottomSheet, Icon, Kbd, PanelDialog, PanelDialogPanel, Pressable, SHEET_BACKDROP_OPACITY, UiText, cx, type IconName, useSheetHiddenBottom } from "../../ui";
import { hostLabel, openAddHost } from "../hosts";
import { browseAvailable, browseProjectDirectory } from "./browse";
import { addProjectRequest, closeAddProject, openNewSessionInFolder, type AddProjectRequest } from "./flow-store";
import { createDirectoryQuery, flowHost } from "./host-data";
import {
  applyAvailableAddProjectHosts,
  backAddProjectPage,
  chooseAddProjectHost,
  currentAddProjectPage,
  moveAddProjectSelection,
  openAddProjectFlow,
  openDirectorySearchPage,
  openNewDirectoryNamePage,
  openNewDirectoryParentPage,
  setAddProjectActiveIndex,
  setAddProjectPageInput,
  setNewDirectoryName,
  updateCurrentAddProjectPage,
  type AddProjectFlowState,
  type AddProjectHost,
  type AddProjectPage,
} from "./model";

export interface AddProjectFlowProps {
  preferredHostId?: string;
  onClose: () => void;
  onSelect: (hostId: string, directory: string) => void;
}

interface FlowRowOption {
  id: string;
  title: string;
  subtitle: string | null;
  /** The subtitle is a path: a narrow row cuts its start, so the folder next to the title stays. */
  subtitleIsPath?: boolean;
  /**
   * What assistive technology and tests read. A row that shows a folder's name has to keep the
   * whole path as its name, since the visible text no longer spells it out.
   */
  accessibilityLabel?: string;
  icon: IconName;
  disabled?: boolean;
  testID: string;
  select: () => void;
}

type AddProjectInputPage = Exclude<AddProjectPage, { kind: "method" }>;

const EMPTY_PATHS: string[] = [];
/** A folder row is 53 pt; the list shows at most 440 pt of rows (the panel is content-sized, and shrinks in a short window). */
const ROW_ESTIMATE = 53;
const LIST_MAX_HEIGHT = 440;
const NAVIGATION_HINT_KEYS = ["Up", "Down"];
const SELECT_HINT_KEYS = ["Enter"];
const ESCAPE_HINT_KEYS = ["Esc"];

function methodIcon(method: AddProjectMethodId): IconName {
  if (method === "browse") return "folder-open";
  if (method === "new-directory") return "folder-plus";
  return "search";
}

function progressText(page: AddProjectPage): string {
  if (page.kind === "new-directory-name") return "Creating directory...";
  return "Adding project...";
}

function emptyText(page: AddProjectPage): string {
  if (page.kind === "host") return "No connected hosts";
  return "No matching options";
}

function pageHostId(page: AddProjectPage): string | null {
  return page.kind === "host" ? null : page.hostId;
}

const PAGE_TITLES: Record<AddProjectPage["kind"], string> = {
  host: "Choose host",
  method: "Add project",
  "directory-search": "Search for directory",
  "new-directory-parent": "Choose parent directory",
  "new-directory-name": "Name directory",
};

const PAGE_PLACEHOLDERS: Record<AddProjectPage["kind"], string> = {
  host: "Search hosts...",
  method: "",
  "directory-search": "Search directories or enter a path...",
  "new-directory-parent": "Search parent directories or enter a path...",
  "new-directory-name": "Directory name",
};

function pageInput(page: AddProjectInputPage): string {
  return page.kind === "new-directory-name" ? page.name : page.query;
}

function pathTestId(path: string): string {
  return `add-project-flow-path-${encodeURIComponent(path)}`;
}

function setPageStatus(
  state: AddProjectFlowState,
  kind: AddProjectPage["kind"],
  input: { isSubmitting?: boolean; error?: string | null },
): AddProjectFlowState {
  return updateCurrentAddProjectPage(state, (page) => (page.kind === kind ? { ...page, ...input } : page));
}

/** The bottom sheet's snap points on a compact layout (the Command Center's). */
const SHEET_SNAP_POINTS = ["60%", "90%"] as const;

/**
 * The overlay that shows the open request (AddProjectFlowHost). Register it once with
 * `registerOverlay`; a new request (Open project again) restarts the flow from its first page.
 */
export function AddProjectFlowHost() {
  useOverlayKeys(() => addProjectRequest() !== null, {
    keys: ["escape", "enter", "up", "down"],
    modal: true,
    allowedActions: ["agent.new"],
  });
  const requests = () => {
    const request = addProjectRequest();
    return request ? [request] : [];
  };
  // On a compact layout (a phone, a narrow browser window) the flow is a bottom sheet; a wide window keeps the panel.
  const flows = () => (
    <Each of={requests()} key={(request: AddProjectRequest) => request.id}>
      {(request: () => AddProjectRequest) => (
        <BookTextProvider>
          <AddProjectFlow
            preferredHostId={request().preferredHostId}
            onClose={closeAddProject}
            onSelect={(hostId, directory) => {
              const onSelect = request().onSelect ?? openNewSessionInFolder;
              closeAddProject();
              onSelect(hostId, directory);
            }}
          />
        </BookTextProvider>
      )}
    </Each>
  );
  return (
    <If
      when={isCompact()}
      else={
        <PanelDialog
          open={addProjectRequest() !== null}
          accessibilityLabel="Add project"
          testID="add-project-flow"
          backdropTestID="add-project-flow-backdrop"
          onClose={closeAddProject}
        >
          {flows()}
        </PanelDialog>
      }
    >
      <BottomSheet
        open={addProjectRequest() !== null}
        onClose={closeAddProject}
        snapPoints={[...SHEET_SNAP_POINTS]}
        backdropOpacity={SHEET_BACKDROP_OPACITY}
        keepsKeyboard
        accessibilityLabel="Add project"
        testID="add-project-flow"
      >
        {flows()}
      </BottomSheet>
    </If>
  );
}

function FlowBackButton(props: { onPress: () => void }) {
  return (
    <Pressable
      onPress={props.onPress}
      hitSlop={8}
      class="group h-5 w-[18px] shrink-0 items-center justify-center"
      accessibilityLabel="Back"
      testID="add-project-flow-back"
    >
      <Icon name="arrow-left" size={18} color="foreground-muted" hoverColor="foreground" class="group-active:tint-foreground" />
    </Pressable>
  );
}

function FlowRow(props: { option: FlowRowOption; active: boolean }) {
  return (
    <Pressable
      accessibilityLabel={props.option.accessibilityLabel}
      disabled={props.option.disabled === true}
      focusable={false}
      selected={props.active}
      highlight="surface1"
      class={cx("flex-row items-center gap-3 px-4 py-2", props.option.disabled ? "opacity-50" : "")}
      onPress={() => props.option.select()}
      testID={props.option.testID}
    >
      <View class="w-[18px] items-center" testID="add-project-flow-row-icon">
        <Icon name={props.option.icon} size={16} color="foreground-muted" />
      </View>
      <View class="min-w-0 flex-1">
        <UiText size="base" numberOfLines={1} testID={`${props.option.testID}-title`}>
          {props.option.title}
        </UiText>
        <If when={props.option.subtitle}>
          {/* A path's start is cut (right-to-left trick on the web). */}
          <UiText
            size="sm"
            color="foreground-muted"
            class="mt-0.5"
            numberOfLines={1}
            style={props.option.subtitleIsPath ? { textOverflow: "ellipsis-start" } : undefined}
            testID={`${props.option.testID}-subtitle`}
          >
            {props.option.subtitle}
          </UiText>
        </If>
      </View>
    </Pressable>
  );
}

/** A footer hint: its keys (`foreground` text, footerKeyText) and what they do, muted. Desktop-only (useHardwareKeyboardPresent). */
function FlowHint(props: { keys: string[]; action: string }) {
  if (!isDesktop) return null;
  return (
    <View class="flex-row items-center gap-1.5">
      <Kbd keys={props.keys} color="foreground" />
      <UiText size="xs" color="foreground-muted">
        {props.action}
      </UiText>
    </View>
  );
}

/** One run of the flow (AddProjectFlow). Keyed by its request: it starts from its first page. */
export function AddProjectFlow(props: AddProjectFlowProps) {
  const core = useCore();
  const hiddenBottom = useSheetHiddenBottom();
  const availableHosts = computed<AddProjectHost[]>(() =>
    core.hosts().flatMap((host) => {
      if (host.link.status() !== "online") return [];
      return [{ serverId: host.id, label: hostLabel(host), canBrowse: isDesktop && browseAvailable() && host.isLocal() }];
    }),
  );
  const state = signal(
    openAddProjectFlow({
      hosts: untracked(availableHosts),
      ...(props.preferredHostId ? { preferredHostId: props.preferredHostId } : {}),
    }),
  );
  const update = (change: (current: AddProjectFlowState) => AddProjectFlowState) => state.set(change(untracked(state)));
  effect(() => {
    const hosts = availableHosts();
    if (untracked(state).hosts !== hosts) update((current) => applyAvailableAddProjectHosts(current, hosts, props.preferredHostId));
  });

  const page = computed(() => currentAddProjectPage(state()));
  const pageKind = computed(() => page().kind);
  const hostId = computed(() => pageHostId(page()));
  const host = computed(() => {
    const id = hostId();
    return id ? (state().hosts.find((candidate) => candidate.serverId === id) ?? null) : null;
  });
  const store = computed(() => {
    const id = hostId();
    return id ? core.host(id) : undefined;
  });
  const hostReads = computed(() => hostReadState(store()));
  const recommendedPaths = computed(() => store()?.recommendedProjectPaths() ?? []);
  const query = computed(() => {
    const current = page();
    return current.kind === "new-directory-name" || current.kind === "method" ? "" : current.query;
  });
  const inputValue = computed(() => {
    const current = page();
    return current.kind === "method" ? "" : pageInput(current);
  });
  const debouncedQuery = signal(untracked(query));
  effect(() => {
    const next = query();
    const timer = setTimeout(() => debouncedQuery.set(next), 250);
    return () => clearTimeout(timer);
  });

  let input: { focus(): void } | undefined;
  effect(() => {
    pageKind();
    const timer = setTimeout(() => input?.focus(), 0);
    return () => clearTimeout(timer);
  });

  const searchesDirectories = computed(() => {
    const kind = pageKind();
    return kind === "directory-search" || kind === "new-directory-parent";
  });
  const directories = createDirectoryQuery();
  effect(() => {
    const target = store();
    const searched = debouncedQuery();
    // A reconnecting client refuses the search, so it waits for the host. Enabling it again when
    // the host is back runs it, and runs again one that failed when the connection dropped.
    const enabled = searchesDirectories() && hostReads() === "online";
    untracked(() => directories.update(target, searched, enabled));
  });

  let submissionInFlight = false;
  let browseInFlight = false;

  const handleBack = () => {
    const previous = backAddProjectPage(untracked(state));
    if (previous) state.set(previous);
    else props.onClose();
  };

  const openSelectedProject = async (serverId: string, directory: string) => {
    const folder = await flowHost(core, serverId).openProject(directory);
    props.onSelect(serverId, folder.directory);
  };

  const openAddedProject = async (path: string, sourceKind: "directory-search" | "method") => {
    const id = untracked(hostId);
    if (!id || !core.host(id) || submissionInFlight) return;
    submissionInFlight = true;
    update((current) => setPageStatus(current, sourceKind, { isSubmitting: true, error: null }));
    try {
      await openSelectedProject(id, path);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to add project";
      update((current) => setPageStatus(current, sourceKind, { isSubmitting: false, error: message }));
    }
    submissionInFlight = false;
  };

  const browse = async () => {
    const id = untracked(hostId);
    if (!id || !core.host(id)?.isLocal() || browseInFlight) return;
    browseInFlight = true;
    try {
      const path = await browseProjectDirectory();
      if (path) await openAddedProject(path, "method");
    } catch {
      update((current) => setPageStatus(current, "method", { error: "Unable to browse for a directory" }));
    }
    browseInFlight = false;
  };

  const selectMethod = (method: AddProjectMethodId) => {
    const id = untracked(hostId);
    if (!id) return;
    if (method === "directory-search") update((current) => openDirectorySearchPage(current, id));
    else if (method === "browse") void browse();
    else update((current) => openNewDirectoryParentPage(current, id));
  };

  const directoryPaths = computed(() => {
    const data = directories.data();
    return data && data.query === query() ? data.paths : EMPTY_PATHS;
  });
  // The host's home folder, looked up only once a typed `~` path needs it (opening the flow asks
  // the host nothing). It runs again with each settled keystroke until the host has answered,
  // so a host that was still connecting at the first `~` does not leave `~` unexpanded; the
  // host keeps the answer, and Open this path expands as a backstop either way.
  const homeFound = signal<{ host: HostStore; home: string } | null>(null);
  const homeDir = computed(() => {
    const found = homeFound();
    return found && found.host === store() ? found.home : undefined;
  });
  effect(() => {
    const target = store();
    const typedHomePath = debouncedQuery().trim().startsWith("~");
    if (!target || !typedHomePath || hostReads() !== "online" || untracked(homeDir)) return;
    let live = true;
    void target.homeDirectory().then((home) => {
      if (live && home) homeFound.set({ host: target, home });
    });
    return () => {
      live = false;
    };
  });
  const pathOptions = computed(() =>
    buildProjectPickerOptions({
      recommendedPaths: recommendedPaths(),
      serverPaths: directoryPaths(),
      query: query(),
      homeDir: homeDir(),
    }),
  );

  const pathRows = (action: string, select: (path: string) => void): FlowRowOption[] =>
    pathOptions().map((option) => {
      const { name, parent } = describeDirectory(option.path);
      return {
        id: option.path,
        title: name,
        subtitle: option.kind === "path" ? action : parent,
        subtitleIsPath: option.kind !== "path",
        accessibilityLabel: option.kind === "path" ? `${option.path}, ${action}` : option.path,
        icon: "folder" as const,
        testID: pathTestId(option.path),
        select: () => select(option.path),
      };
    });

  const rows = computed<FlowRowOption[]>(() => {
    const current = page();
    if (current.kind === "host") {
      const hosts = state().hosts;
      // The rows name a host by its daemon's id; the flow keys hosts by Core id.
      const daemonId = (choice: AddProjectHost) => core.host(choice.serverId)?.serverId() ?? choice.serverId;
      const byDaemonId = hosts.map((choice) => ({ hostId: daemonId(choice), label: choice.label, canBrowse: choice.canBrowse }));
      const matching = new Set(filterAddProjectHosts(byDaemonId, current.query).map((choice) => choice.hostId));
      const choices = hosts
        .filter((choice) => matching.has(daemonId(choice)))
        .map<FlowRowOption>((choice) => ({
          id: choice.serverId,
          title: choice.label,
          subtitle: daemonId(choice),
          icon: "server",
          testID: `add-project-flow-host-${choice.serverId}`,
          select: () => update((state) => chooseAddProjectHost(state, choice.serverId)),
        }));
      if (hosts.length === 0) {
        choices.push({
          id: "add-host",
          title: "Add host",
          subtitle: "No connected hosts",
          icon: "plus",
          testID: "add-project-flow-add-host",
          select: () => {
            props.onClose();
            openAddHost();
          },
        });
      }
      return choices;
    }
    if (current.kind === "method") {
      const chosen = host();
      if (!chosen) return [];
      return buildAddProjectMethods(chosen).map((method) => ({
        id: method.id,
        title: method.label,
        subtitle: method.description,
        icon: methodIcon(method.id),
        testID: `add-project-flow-method-${method.id}`,
        select: () => selectMethod(method.id),
      }));
    }
    if (current.kind === "directory-search") {
      return pathRows("Open this path", (path) => void openAddedProject(path, "directory-search"));
    }
    if (current.kind === "new-directory-parent") {
      return pathRows("Use this parent", (path) => update((state) => openNewDirectoryNamePage(state, current.hostId, path)));
    }
    return [];
  });

  const activeIndex = computed(() => {
    const count = rows().length;
    return count === 0 ? 0 : Math.min(page().activeIndex, count - 1);
  });
  const activeRowId = () => rows()[activeIndex()]?.id;
  // The list's cells come and go, so it is scrolled by index. A highlight that moved past an edge of the
  // viewport brings its row to that edge (down: its bottom, up: its top), as the old reveal did; a row
  // already in view does not move the list.
  let list: ListRef | undefined;
  let visibleKeys = new Set<string>();
  let lastActive = 0;
  effect(() => {
    const index = activeIndex();
    untracked(() => {
      const row = rows()[index];
      const movedDown = index > lastActive;
      lastActive = index;
      if (!row || !list || visibleKeys.has(row.id)) return;
      list.scrollToIndex({ index, viewPosition: movedDown ? 1 : 0, animated: false });
    });
  });

  const createDirectory = async () => {
    const current = untracked(page);
    const target = untracked(store);
    if (current.kind !== "new-directory-name" || !target) return;
    const name = current.name.trim();
    const nameError = directoryNameError(name);
    if (nameError) {
      update((state) => setPageStatus(state, "new-directory-name", { error: nameError }));
      return;
    }
    if (submissionInFlight) return;
    submissionInFlight = true;
    update((state) => setPageStatus(state, "new-directory-name", { isSubmitting: true, error: null }));
    try {
      const directory = await target.createProjectDirectory(current.parentPath, name);
      await openSelectedProject(current.hostId, directory);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to create directory";
      update((state) => setPageStatus(state, "new-directory-name", { isSubmitting: false, error: message }));
    }
    submissionInFlight = false;
  };

  const submitActive = () => {
    if (untracked(pageKind) === "new-directory-name") {
      void createDirectory();
      return;
    }
    const option = untracked(rows)[untracked(activeIndex)];
    if (option && !option.disabled) option.select();
  };

  const moveSelection = (direction: "next" | "previous") => {
    const next = moveAddProjectSelection(
      untracked(activeIndex),
      untracked(rows).map((row) => row.disabled !== true),
      direction,
    );
    update((current) => setAddProjectActiveIndex(current, next));
  };

  // handleKey (the overlay registration's Escape, Enter, ArrowUp, ArrowDown), over the input too; and Modal
  // onRequestClose={isWeb ? undefined : handleBack}: Android hardware Back steps back a page or closes. Both stand
  // down while another page covers this one (Settings), as they did while it was unmade.
  const shown = usePageShown();
  effect(() => {
    if (!shown()) return;
    const always = { when: "always", overFocused: true } as const;
    const offs = [
      keymap.bind("escape", () => handleBack(), always),
      keymap.bind("enter", () => submitActive(), always),
      keymap.bind("down", () => moveSelection("next"), { ...always, repeat: true }),
      keymap.bind("up", () => moveSelection("previous"), { ...always, repeat: true }),
    ];
    const back = isAndroid
      ? BackHandler.on("press", () => {
          handleBack();
          return true;
        })
      : undefined;
    return () => {
      for (const off of offs) off();
      back?.();
    };
  });

  const handleInputChange = (value: string) =>
    update((current) =>
      currentAddProjectPage(current).kind === "new-directory-name"
        ? setNewDirectoryName(current, value)
        : setAddProjectPageInput(current, value),
    );
  const isSubmitting = computed(() => {
    const current = page();
    return "isSubmitting" in current && current.isSubmitting;
  });
  // While the host is away the search waits: connecting reads as loading, offline says so, and an
  // earlier failure is not shown, because the search runs again when the host is back.
  const hostOffline = computed(() => searchesDirectories() && hostReads() === "offline");
  const loading = computed(
    () => searchesDirectories() && (hostReads() === "connecting" || query() !== debouncedQuery() || directories.fetching()),
  );
  const queryError = computed(() =>
    searchesDirectories() && hostReads() === "online" && directories.failed() ? "Unable to search directories" : null,
  );
  const preview = computed(() => {
    const current = page();
    return current.kind === "new-directory-name" && current.name.trim()
      ? joinDirectoryPath(current.parentPath, current.name.trim())
      : null;
  });
  const pageError = computed(() => page().error);
  const showRows = () => !isSubmitting() && !loading() && !queryError() && !hostOffline();
  // The result set the list shows. While a new query loads, the set it replaces stays until the new one lands (the
  // loading line still shows), so the list is never given an empty `each` between two sets and its height never
  // falls to 0 in between. Submitting, an error, a host away and other pages show nothing, as before.
  const results = computed<{ page: string; rows: FlowRowOption[] } | null>(
    (previous: { page: string; rows: FlowRowOption[] } | null | undefined) => {
    const page = pageKind();
    if (showRows()) return { page, rows: rows() };
    const keeps = hostReads() === "online" && loading() && !isSubmitting() && !queryError() && previous?.page === page;
    return keeps && previous ? previous : null;
  });
  const listHeight = () => {
    const shown = results();
    return Math.min(shown ? shown.rows.length * ROW_ESTIMATE + 16 : 0, LIST_MAX_HEIGHT);
  };

  // The page's content: the panel on a wide window, the sheet's own content on a compact layout (no panel chrome).
  const body = () => (
    <>
      <View class="shrink-0 gap-2 border-b border-border px-4 pt-2 pb-3">
        <View class="min-h-5 flex-row items-center gap-2">
          <If when={state().pages.length > 1}>
            <FlowBackButton onPress={handleBack} />
          </If>
          <View class="min-w-0 flex-1 flex-row items-baseline gap-2" testID="add-project-flow-title">
            <UiText size="sm" numberOfLines={1} class="min-w-0 shrink">
              {PAGE_TITLES[page().kind]}
            </UiText>
            <If when={host()}>
              {(chosen) => (
                <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink">
                  {chosen().label}
                </UiText>
              )}
            </If>
          </View>
        </View>
        {/* One input per page: the source replaces the input's text and focuses it as the page changes
            (replaceText); a fresh input also takes the page's placeholder, which AppKit does not redraw. */}
        <Each of={pageKind() === "method" ? [] : [pageKind()]} key={(kind: string) => kind}>
          {() => (
            <BareInput
              ref={(ref: { focus(): void }) => (input = ref)}
              value={inputValue()}
              autoFocus
              readonly={isSubmitting()}
              returnKeyType="go"
              placeholder={PAGE_PLACEHOLDERS[page().kind]}
              accessibilityLabel={PAGE_PLACEHOLDERS[page().kind]}
              class="py-1"
              testID="add-project-flow-input"
              onChange={(event: { value: string }) => handleInputChange(event.value)}
              onSubmit={isNative ? () => submitActive() : undefined}
            />
          )}
        </Each>
      </View>
      <View class="shrink-0">
          <If when={preview()}>
            {(path) => (
              <UiText size="base" color="foreground-muted" class="px-4 py-2" testID="add-project-flow-path-preview">
                {shortenPath(path())}
              </UiText>
            )}
          </If>
          <If when={isSubmitting()}>
            <UiText size="base" color="foreground-muted" class="p-4" testID="add-project-flow-progress">
              {progressText(page())}
            </UiText>
          </If>
          <If when={!isSubmitting() && pageError()}>
            <UiText size="sm" color="destructive-text" class="px-4 py-3" testID="add-project-flow-error">
              {pageError()}
            </UiText>
          </If>
          <If when={!isSubmitting() && queryError()}>
            <UiText size="sm" color="destructive-text" class="px-4 py-3" testID="add-project-flow-query-error">
              {queryError()}
            </UiText>
          </If>
          <If when={!isSubmitting() && hostOffline()}>
            <UiText size="base" color="foreground-muted" class="p-4" testID="add-project-flow-host-offline">
              Host is not connected
            </UiText>
          </If>
          <If when={!isSubmitting() && loading()}>
            <UiText size="base" color="foreground-muted" class="p-4" testID="add-project-flow-loading">
              Loading...
            </UiText>
          </If>
          <If when={showRows() && rows().length === 0 && pageKind() !== "new-directory-name"}>
            <UiText size="base" color="foreground-muted" class="p-4" testID="add-project-flow-empty">
              {emptyText(page())}
            </UiText>
          </If>
      </View>
      <List
        ref={(node: ListRef | undefined) => {
          list = node;
        }}
        each={results()?.rows ?? []}
        keyExtractor={(row: FlowRowOption) => row.id}
        estimatedItemSize={ROW_ESTIMATE}
        keyboardShouldPersistTaps="handled"
        class="min-h-0 shrink"
        contentStyle={{ paddingTop: 8, paddingBottom: 8 + hiddenBottom() }}
        scrollbar={false}
        style={{ height: listHeight() }}
        viewabilityConfig={{ itemVisibleThreshold: 1 }}
        onViewableItemsChange={(info) => {
          visibleKeys = new Set(info.viewableItems.map((token) => token.key));
        }}
        testID="add-project-flow-results"
      >
        {(row: () => FlowRowOption) => <FlowRow option={row()} active={row().id === activeRowId()} />}
      </List>
      <If when={isDesktop}>
        <View class="shrink-0 flex-row flex-wrap items-center gap-4 border-t border-border px-4 py-2" testID="add-project-flow-footer">
          <FlowHint keys={NAVIGATION_HINT_KEYS} action="Navigate" />
          <FlowHint keys={SELECT_HINT_KEYS} action="Select" />
          <FlowHint keys={ESCAPE_HINT_KEYS} action={state().pages.length > 1 ? "Back" : "Close"} />
        </View>
      </If>
    </>
  );
  return (
    <If
      when={isCompact()}
      else={
        <PanelDialogPanel
          testID={`add-project-flow-page-${pageKind()}`}
          accessibilityLabel={`Add project: ${pageKind()}`}
        >
          {body()}
        </PanelDialogPanel>
      }
    >
      <View class="min-h-0 flex-1" testID={`add-project-flow-page-${pageKind()}`} accessibilityLabel={`Add project: ${pageKind()}`}>
        {body()}
      </View>
    </If>
  );
}
