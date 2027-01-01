// The Command Center (desktop panel): a 640×560 panel 48 pt from the top over the app's 52 % black backdrop, fading in and out
// with NSH's dialog fade (250 ms in). The list is NSH `Command` fed with the ranking in results.ts; its search field is
// off and the palette's own header (scope chip, input, spinner), tabs and notices sit above it.
// The keys follow the overlay handler: Escape closes at once, Tab and
// Shift+Tab cycle the tabs, Up / Down move the list's highlight and Return runs it, and Backspace on
// an empty query leaves a tab for All.
import { computed, effect, type Edges, keymap, signal, untracked, View } from "nsh";
import { Command, type CommandItem, type CommandRef, Tab, Tabs } from "nsh/base";
import { sessionDoneStay, shortenPath, useCore, type Core } from "../../../core";
import { isCompact, navigate } from "../../../app";
import { BareInput, BottomSheet, controlSizing, type ControlSizing, Icon, PanelDialog, PanelDialogPanel, rowIconHitSlop, SHEET_BACKDROP_OPACITY, sizingClass, Spinner, UiText, cx, useSheetHiddenBottom } from "../../../ui";
import { archivedFailures, archivedLoading, ensureArchived } from "../../history/archived";
import { buildBuiltInRows } from "../built-in";
import { commandContext } from "../context";
import { createFolderFileSearch } from "../file-search";
import { COMMAND_CENTER_LINE_HEIGHT, COMMAND_CENTER_LIST_METRICS } from "../logic/list-metrics";
import {
  buildContributionSections,
  compareResultSections, keepResultOrder,
  filterAndRankBuiltInResults,
  isCommandCenterResultDisabled,
  joinSubtitleParts,
  moveActiveResultId,
  PINNED_SECTION_BAND,
  preserveActiveResultId,
  type CommandCenterFileResult,
  type CommandCenterFolderResult,
  type CommandCenterResult,
  type CommandCenterResultSection,
  type CommandCenterSearchFields,
  type CommandCenterSessionIdResult,
  type CommandCenterSessionResult,
} from "../logic/results";
import {
  parseSessionIdQuery,
  sameSessionIdQuery,
  sessionIdNotice,
  type SessionIdLookup,
  type SessionIdQuery,
} from "../logic/session-id";
import { createSessionIdLookup } from "../session-id-lookup";
import {
  availableCommandCenterTabs,
  COMMAND_CENTER_TAB_LABELS,
  commandCenterPlaceholder,
  cycleCommandCenterTab,
  type CommandCenterTab,
} from "../logic/tabs";
import { CommandCenterSources } from "../sources";
import {
  closeCommandCenter,
  commandCenterContributions,
  commandCenterIsOpen,
  commandCenterScope,
  setCommandCenterScope,
} from "../state";
import { ResultContent } from "./rows";

/** The list's metrics: the compact layout's rows are taller (list-metrics.ts `compact`, spacing 3). */
const metrics = () => (isCompact() ? COMMAND_CENTER_LIST_METRICS.compact : COMMAND_CENTER_LIST_METRICS.desktop);
/** COMMAND_CENTER_SNAP_POINTS: the compact native sheet rests at 60 % and 90 %. */
const SHEET_SNAP_POINTS = ["60%", "90%"] as const;
const ARCHIVE_SEARCH_GRACE_MS = 1000;

/** A folder matches on its name and subtitle first, then on the titles of its sessions. */
function folderSearchFields(result: CommandCenterFolderResult): CommandCenterSearchFields {
  return { visible: [result.title, result.subtitle], hidden: result.sessionTitles ?? [] };
}

/** Keep hidden directory matching below the title and subtitle users can read. */
function sessionSearchFields(result: CommandCenterSessionResult): CommandCenterSearchFields {
  return { visible: [result.title, result.subtitle], hidden: [result.session.location.directory] };
}

function sectionsForTab(
  tab: CommandCenterTab,
  builtIn: CommandCenterResultSection[],
  files: CommandCenterResultSection[],
  contributions: CommandCenterResultSection[],
): CommandCenterResultSection[] {
  if (tab === "files") return files;
  if (tab === "workspaces") return builtIn;
  if (tab === "actions") return contributions;
  return [...contributions, ...files, ...builtIn];
}

/** A pasted session reference is looked up where folders and sessions are searched. */
function looksUpSessionIds(tab: CommandCenterTab): boolean {
  return tab === "all" || tab === "workspaces";
}

/** One row per host the pasted session is on; an archived one opens read-only, as History opens it. */
function sessionIdSections(lookup: SessionIdLookup | null): CommandCenterResultSection[] {
  const results = (lookup?.matches ?? []).map<CommandCenterSessionIdResult>((match) => {
    const { serverId, session } = match;
    const archived = session.time.archived !== undefined;
    return {
      kind: "session-id",
      id: `session-id:${serverId}:${session.id}`,
      serverId,
      session,
      title: session.title || session.id,
      // Every row names its host: the same ID can be on more than one.
      subtitle: joinSubtitleParts([match.label, shortenPath(session.location.directory), archived ? "Archived" : null]),
      activityAt: new Date(sessionDoneStay(session)),
      run: () => navigate({ kind: "session", hostId: serverId, sessionId: session.id, ...(archived ? { archived: true } : {}) }),
    };
  });
  return [{ id: "session-id", band: PINNED_SECTION_BAND, rank: 1, title: "Session ID", results }];
}

function visibleFolders(folders: CommandCenterFolderResult[], query: string): CommandCenterFolderResult[] {
  return query.trim() ? folders : folders.filter((folder) => !folder.archivedOnly);
}

function resultLabel(result: CommandCenterResult): string {
  if (result.kind === "file") return [result.title, result.subtitle].filter(Boolean).join(" ");
  if (result.kind !== "contribution") return result.title;
  const presentation = result.contribution.presentation;
  return presentation.kind === "action" ? presentation.title : presentation.path.join(" › ");
}

function hasSubtitleLine(result: CommandCenterResult): boolean {
  if (result.kind === "folder" || result.kind === "session" || result.kind === "session-id") return true;
  if (result.kind === "file") return false;
  const presentation = result.contribution.presentation;
  return presentation.kind === "action" && Boolean(presentation.subtitle);
}

/**
 * The overlay: mount once (`registerOverlay`). It renders nothing while closed. The layer fades in and out
 * (NSH's dialog fade, 250 ms); its keys are the surface's (Escape closes).
 */
export function CommandCenter() {
  const core = useCore();
  // On a compact layout (a phone, a narrow browser window) the Command Center is a bottom sheet: 60 % / 90 %, the
  // 0.52 backdrop, a drag down closes it, its field keeps the keyboard. A wide window keeps the panel.
  const sheet = () => isCompact();
  return (
    <>
      <CommandCenterSources core={core} />
      <If
        when={sheet()}
        else={
          <PanelDialog
            open={commandCenterIsOpen()}
            accessibilityLabel="Command Center"
            testID="command-center"
            backdropTestID="command-center-backdrop"
            height={560}
            onClose={() => closeCommandCenter()}
          >
            <If when={commandCenterIsOpen()}>
              <CommandCenterSurface core={core} sheet={false} />
            </If>
          </PanelDialog>
        }
      >
        <BottomSheet
          open={commandCenterIsOpen()}
          onClose={() => closeCommandCenter()}
          snapPoints={[...SHEET_SNAP_POINTS]}
          backdropOpacity={SHEET_BACKDROP_OPACITY}
          keepsKeyboard
          accessibilityLabel="Command Center"
          testID="command-center"
        >
          <If when={commandCenterIsOpen()}>
            <CommandCenterSurface core={core} sheet />
          </If>
        </BottomSheet>
      </If>
    </>
  );
}

const COMMAND_PAD_ID = "__sheet-bottom-pad";

function CommandCenterSurface(props: { core: Core; sheet: boolean }) {
  const core = props.core;
  const hiddenBottom = useSheetHiddenBottom();
  const selectedTab = signal<CommandCenterTab>("all");
  const query = signal("");
  let input: { focus(): void } | undefined;
  let command: CommandRef | undefined;

  const scope = () => commandCenterScope();
  const tab = (): CommandCenterTab => (scope() === "files" ? "files" : selectedTab());
  const setTab = (next: CommandCenterTab) => {
    selectedTab.set(next);
    if (scope()) setCommandCenterScope(null);
    input?.focus();
  };
  const clearScope = () => {
    setCommandCenterScope(null);
    selectedTab.set("all");
    input?.focus();
  };
  const context = computed(() => commandContext(core));

  // ── Session references (session-id.ts) ──
  // The query names a session: the palette lists the hosts' answers for its ID, nothing else.
  let heldReference: SessionIdQuery | null = null;
  const sessionIdQuery = computed(() => {
    const next = looksUpSessionIds(tab()) ? parseSessionIdQuery(query()) : null;
    if (!sameSessionIdQuery(heldReference, next)) heldReference = next;
    return heldReference;
  });
  const sessionIdLookup = createSessionIdLookup(core, sessionIdQuery);
  const idSections = computed(() => sessionIdSections(sessionIdLookup()));
  const sessionIdMode = () => sessionIdQuery() !== null;
  const sessionIdLoading = () => sessionIdMode() && (sessionIdLookup()?.checking ?? true);
  /** The lookup's progress or outcome, while there is something to say. */
  const sessionIdStatus = () => {
    if (!sessionIdMode()) return null;
    const lookup = sessionIdLookup();
    return lookup ? sessionIdNotice(lookup) : "Looking up the session...";
  };
  const sessionIdMatches = () => sessionIdLookup()?.matches.length ?? 0;

  // ── Archive demand ──
  // A session reference is looked up by its ID, without reading every host's archive.
  const searching = () => Boolean(query().trim()) && parseSessionIdQuery(query()) === null;
  const workspaceTab = () => tab() === "all" || tab() === "workspaces";
  const retained = signal(false);
  effect(() => {
    if (!workspaceTab()) {
      retained.set(false);
      return;
    }
    if (searching()) {
      retained.set(true);
      return;
    }
    const timer = setTimeout(() => retained.set(false), ARCHIVE_SEARCH_GRACE_MS);
    return () => clearTimeout(timer);
  });
  const archiveDemand = () => workspaceTab() && (searching() || retained());
  effect(() => {
    if (!archiveDemand()) return;
    const hosts = core.hosts();
    untracked(() => {
      for (const host of hosts) void ensureArchived(host);
    });
  });
  const archivedIsLoading = () => archiveDemand() && archivedLoading(core.hosts());
  const archivedFailed = () => archiveDemand() && archivedFailures(core.hosts()).length > 0;

  // ── Rows ──
  const builtInRows = computed(() => buildBuiltInRows(core, archiveDemand()));
  const fileSearch = createFolderFileSearch({
    enabled: () => tab() === "files" || (tab() === "all" && Boolean(query().trim()) && parseSessionIdQuery(query()) === null),
    query,
    source: () => {
      const c = context();
      return {
        host: core.host(c.serverId),
        directory: c.directory,
        panelDirectory: c.panelDirectory,
        hostId: c.serverId,
        sessionID: c.sessionID,
      };
    },
  });
  const tabs = () => availableCommandCenterTabs(fileSearch.available() || scope() === "files");

  const builtInSections = computed<CommandCenterResultSection[]>(() => {
    const q = query();
    const t = tab();
    const rows = builtInRows();
    return [
      {
        id: "folders",
        band: t === "all" && !q.trim() ? -1 : PINNED_SECTION_BAND,
        rank: 2,
        title: t === "all" && !q.trim() ? "Recent workspaces" : "Folders",
        results: filterAndRankBuiltInResults(visibleFolders(rows.folders, q), q, folderSearchFields, t === "all" ? 3 : Infinity),
      },
      {
        id: "sessions",
        band: PINNED_SECTION_BAND,
        rank: 3,
        title: "Sessions",
        results: filterAndRankBuiltInResults(rows.sessions, q, sessionSearchFields, t === "workspaces" ? Infinity : undefined),
      },
    ];
  });
  const fileSections = computed<CommandCenterResultSection[]>(() => {
    const results = fileSearch.entries().map<CommandCenterFileResult>((entry) => ({
      kind: "file",
      id: `file:${entry.path}`,
      filePath: entry.path,
      title: entry.name,
      subtitle: entry.directory,
      run: () => fileSearch.openFile(entry.path),
    }));
    // File rows are matched by the daemon: pinned, so the section comparator stays total.
    return [{ id: "files", band: PINNED_SECTION_BAND, rank: 4, title: "Files", results }];
  });
  const contributionSections = computed(() =>
    buildContributionSections(commandCenterContributions().contributions, query(), { includeQueryOnly: tab() === "actions" }),
  );
  const sections = computed(() =>
    // A session reference lists only the sessions it names.
    sessionIdMode() ? idSections() : sectionsForTab(tab(), builtInSections(), fileSections(), contributionSections()),
  );
  /**
   * A connected host's projects or control folder are still on their first read, so folders can arrive and
   * lead the list (true while either the projects or the control folder is still loading).
   */
  const foldersLoading = () => core.hosts().some((host) => host.foldersLoading());
  const builtInRowsLoading = () =>
    (tab() === "all" || tab() === "workspaces") && (foldersLoading() || (Boolean(query().trim()) && archivedIsLoading()));
  // While results are still arriving the selection follows the top row (interaction.ts `followingFirst`).
  const resultsLoading = () =>
    fileSearch.loading() ||
    ((tab() === "all" || tab() === "actions") && commandCenterContributions().loading) ||
    builtInRowsLoading() ||
    sessionIdLoading();

  /** The tab and query of a settled list; "" while its results are still arriving. */
  let settled = "";
  /**
   * The Command's items: the projection's order, each result under its section's id. A settled list keeps the order it
   * opened in (keepResultOrder) until the tab, the query or the palette changes.
   */
  const ordered = computed<CommandCenterResultSection[]>((previous) => {
    const next = sections()
      .filter((section) => section.results.length > 0)
      .sort(compareResultSections);
    const key = resultsLoading() ? "" : `${tab()}\n${query()}`;
    const keep = previous !== undefined && key !== "" && key === settled;
    settled = key;
    return keep ? keepResultOrder(previous, next) : next;
  });
  const resultsById = computed(() => {
    const map = new Map<string, { result: CommandCenterResult; height: number }>();
    for (const section of ordered())
      for (const result of section.results)
        map.set(result.id, { result, height: hasSubtitleLine(result) ? metrics().twoLineRow : metrics().singleLineRow });
    return map;
  });
  const sectionTitles = computed(() => new Map(ordered().map((section) => [section.id, section.title])));
  const items = computed<CommandItem[]>(() =>
    ordered().flatMap((section) =>
      section.results.map((result) => ({ id: result.id, label: resultLabel(result), group: section.id })),
    ),
  );
  // A trailing spacer row in the sheet: its panel is as tall as the largest snap point, so the part below the
  // visible bottom at a smaller detent is padded after the last result for the list to scroll it into view. It is
  // a disabled Command item, so it names itself "End of list" rather than sitting unnamed in the accessibility tree.
  const commandItems = computed<CommandItem[]>(() => {
    const list = items();
    const pad = hiddenBottom();
    return pad > 0 && list.length > 0 ? [...list, { id: COMMAND_PAD_ID, label: "End of list", group: list[list.length - 1]?.group, disabled: true }] : list;
  });

  // ── Selection ──
  // Command owns the highlight and brings it into view. On top of its own rule (a row still listed keeps it, else the first
  // row takes it) the palette follows the top row while results load, until a key or the pointer moves the highlight, and the
  // Files tab holds still while it loads, as it keeps the previous entries until the next ones arrive.
  const selectable = computed(() => ordered().flatMap((section) => section.results));
  let highlighted: string | null = null;
  /** The row Command highlights: what it last reported or was last told. */
  let shown: string | null = null;
  let following = true;
  /** Set while the list takes new items: its own re-highlight is not the pointer. */
  let syncing = false;
  let lastTab = tab();
  let lastQuery = query();
  effect(() => {
    const currentTab = tab();
    const text = query();
    const list = selectable();
    const loading = resultsLoading();
    untracked(() => {
      syncing = true;
      if (currentTab !== lastTab || text !== lastQuery) {
        following = true;
        highlighted = null;
      }
      lastTab = currentTab;
      lastQuery = text;
      if (currentTab !== "files" || !loading) {
        highlighted = following ? (list[0]?.id ?? null) : preserveActiveResultId(highlighted, list);
        if (!loading) following = false;
      }
      queueMicrotask(() => {
        syncing = false;
        // `highlight` scrolls its row into view: told again after every live update, it pulls a scrolled list back.
        if (highlighted && highlighted !== shown) command?.highlight((shown = highlighted));
      });
    });
  });
  const move = (direction: "next" | "previous") => {
    if ((tab() === "files" && resultsLoading()) || selectable().length === 0) return;
    following = false;
    highlighted = moveActiveResultId(highlighted, selectable(), direction);
    if (highlighted) command?.highlight((shown = highlighted));
  };

  const select = (id: string) => {
    const entry = resultsById().get(id);
    if (!entry) return;
    // A disabled row explains itself in its subtitle; selecting it leaves the list open.
    if (isCommandCenterResultDisabled(entry.result)) return;
    closeCommandCenter();
    void entry.result.run();
  };

  // ── Keys (handleOverlayKeyDown) ──
  const always = { when: "always", overFocused: true } as const;
  keymap.bind("escape", () => closeCommandCenter(), always);
  keymap.bind("tab", () => setTab(cycleCommandCenterTab(tab(), false, tabs())), always);
  keymap.bind("shift+tab", () => setTab(cycleCommandCenterTab(tab(), true, tabs())), always);
  keymap.bind("down", () => move("next"), { ...always, repeat: true });
  keymap.bind("up", () => move("previous"), { ...always, repeat: true });
  keymap.bind("enter", () => void (highlighted && select(highlighted)), always);
  keymap.bind(
    "backspace",
    () => {
      if (!query().trim() && tab() !== "all") {
        setCommandCenterScope(null);
        selectedTab.set("all");
      }
    },
    { ...always, passThrough: true, repeat: true },
  );

  // With nothing found yet, a session reference's lookup progress or outcome takes the list's place.
  const emptyHidden = () =>
    sessionIdMode()
      ? sessionIdStatus() === null
      : Boolean(fileSearch.error()) || fileSearch.loading() || (archivedIsLoading() && (tab() === "all" || tab() === "workspaces"));
  const showArchiveNotice = () =>
    Boolean(query().trim()) && !sessionIdMode() && (tab() === "all" || tab() === "workspaces") && (archivedIsLoading() || archivedFailed());

  const body = () => (
    <>
      <View class="flex-row items-center gap-2 border-b border-border px-4 py-3" testID="command-center-header">
        <If when={scope() === "files"}>
          <ScopeChip label="Files" onRemove={clearScope} />
        </If>
        <BareInput
          ref={(r) => (input = r)}
          value={query()}
          autoFocus
          placeholder={commandCenterPlaceholder(tab())}
          accessibilityLabel={commandCenterPlaceholder(tab())}
          accessibilityHint="Tab changes category."
          testID="command-center-input"
          class="min-w-0 flex-1 py-1"
          onChange={(event) => query.set(event.value)}
        />
        <View class="items-center justify-center" style={{ width: 14, height: 14 }} testID="command-center-file-search-status">
          <If when={fileSearch.loading()}>
            <Spinner size={14} color="foreground-muted" accessibilityLabel="Searching files..." />
          </If>
        </View>
      </View>
      <CommandCenterTabs tab={tab()} tabs={tabs()} onSelect={setTab} />
      <If when={showArchiveNotice()}>
        <UiText size="sm" color="foreground-muted" class="px-4 py-1" testID="command-center-archive-notice">
          {archivedFailed()
            ? "Some archived sessions could not be loaded. Open History to retry."
            : "Searching archived sessions..."}
        </UiText>
      </If>
      <If when={sessionIdMode() && sessionIdMatches() > 0 && sessionIdStatus()}>
        {(notice) => (
          <View accessibilityLiveRegion="polite" class="px-4 py-1">
            <UiText size="sm" color="foreground-muted" testID="command-center-session-id-notice">
              {notice()}
            </UiText>
          </View>
        )}
      </If>
      <If when={fileSearch.error()}>
        {(message) => (
          <View class="border-b border-border px-4 py-3">
            <UiText size="base" color="status-danger-text" testID="command-center-file-search-error">
              {`Error: ${message()}`}
            </UiText>
          </View>
        )}
      </If>
      <Command
        ref={(r) => (command = r)}
        items={commandItems()}
        searchable={false}
        filterable={false}
        loading={emptyHidden()}
        accessibilityLabel="Command Center results"
        testID="command-center-results"
        class="flex-1"
        listClass="flex-1"
        itemClass="group px-4 justify-center focus:bg-surface1"
        separatorClass="my-2 h-px bg-border"
        empty={
          // It stands below the list's empty box, so a resting sheet would hide it without the room for its hidden part.
          <View style={{ paddingBottom: hiddenBottom() }}>
            <If
              when={sessionIdMode()}
              else={
                <UiText size="base" color="foreground-muted" class="px-4 py-6 text-center" testID="command-center-empty">
                  No matches
                </UiText>
              }
            >
              <View accessibilityLiveRegion="polite" class="px-4 py-6">
                <UiText size="base" color="foreground-muted" class="text-center" testID="command-center-session-id-notice">
                  {sessionIdStatus() ?? ""}
                </UiText>
              </View>
            </If>
          </View>
        }
        renderGroup={(group) => <SectionHeader title={sectionTitles().get(group.heading)} />}
        renderItem={(entry) =>
          entry.id === COMMAND_PAD_ID ? (
            <View testID="command-center-bottom-pad" style={{ height: hiddenBottom() }} />
          ) : (
            <If when={resultsById().get(entry.id)}>
              {(row) => <ResultContent core={core} result={row().result} height={row().height} query={query()} />}
            </If>
          )
        }
        onSelect={(event) => select(event.id)}
        onHighlightChange={(event) => {
          if (event.highlighted) shown = event.highlighted;
          if (syncing || !event.highlighted || event.highlighted === highlighted) return;
          following = false;
          highlighted = event.highlighted;
        }}
      />
    </>
  );
  // The sheet's content fills what shows at its snap point (bottomSheetHeader has the panel header's padding). Its
  // field is a BottomSheetTextInput: the BottomSheet stands on the keyboard at its largest snap point.
  return (
    <If
      when={props.sheet}
      else={
        <PanelDialogPanel testID="command-center-panel">{body()}</PanelDialogPanel>
      }
    >
      <View class="min-h-0 flex-1" testID="command-center-panel">
        {body()}
      </View>
    </If>
  );
}

/** A section's label (SectionRow): `sm` muted, 16 line, bottom-aligned with an 8 pt gap each side. */
function SectionHeader(props: { title: string | undefined }) {
  return (
    <If when={props.title} else={<View style={{ height: 0 }} />}>
      {(title) => (
        <View class="justify-end" style={{ height: metrics().sectionTitle }}>
          <UiText
            size="sm"
            color="foreground-muted"
            class="px-4 pb-2"
            style={{ lineHeight: COMMAND_CENTER_LINE_HEIGHT.sectionLabel }}
          >
            {title()}
          </UiText>
        </View>
      )}
    </If>
  );
}

/** The tabs sit 12 pt apart (`gap-3`): the 22 pt All tab takes 3 pt each side on a pointer to reach 28; touch tabs are at least 44 wide themselves. */
export function commandCenterTabHitSlop(sizing: ControlSizing = controlSizing()): Partial<Edges> | undefined {
  if (sizing !== "pointer") return undefined;
  const slop = rowIconHitSlop(22, 12, sizing);
  return { left: slop.left, right: slop.right };
}

function CommandCenterTabs(props: {
  tab: CommandCenterTab;
  tabs: readonly CommandCenterTab[];
  onSelect(tab: CommandCenterTab): void;
}) {
  const tabSlop = () => commandCenterTabHitSlop();
  return (
    <Tabs class="flex-row flex-wrap gap-3 px-4">
      <Each of={props.tabs}>
        {(item) => (
          <Tab
            accessibilityLabel={COMMAND_CENTER_TAB_LABELS[item()]}
            selected={props.tab === item()}
            focusable={false}
            testID={`command-center-tab-${item()}`}
            class={cx(
              "min-h-[44px] items-center justify-center border-b-2 py-2",
              sizingClass("min-w", { touch: 44, pointer: 22 }),
              props.tab === item() ? "border-border-accent" : "border-transparent",
            )}
            hitSlop={tabSlop()}
            onPress={() => props.onSelect(item())}
          >
            <UiText size="sm" color={props.tab === item() ? "foreground" : "foreground-muted"}>
              {COMMAND_CENTER_TAB_LABELS[item()]}
            </UiText>
          </Tab>
        )}
      </Each>
    </Tabs>
  );
}

// The chip sits at the input's own height and type size so it reads as the scope of the field.
function ScopeChip(props: { label: string; onRemove(): void }) {
  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      focusable={false}
      testID="command-center-files-scope"
      class="mr-1 flex-row items-center gap-1.5 self-stretch rounded-(--radius-chip-6) border border-border bg-surface2 px-2"
      onPress={props.onRemove}
    >
      <Icon name="folder" size={14} strokeWidth={2.2} color="foreground-muted" />
      <UiText size="base" weight="medium">
        {props.label}
      </UiText>
      <Icon name="x" size={12} strokeWidth={2.2} color="foreground-muted" />
    </View>
  );
}
