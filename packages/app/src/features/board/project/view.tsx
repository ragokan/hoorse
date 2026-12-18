// The Project view (PLAN §1.5, §2 D): one GitHub project's Status columns (wide) or status chips over one
// column (compact). Read-only. The Mine/Team filter is on the device and the counts come from the server's
// columns; "Show more" expands one column whole. Polls every BOARD.pollMs only while the page is shown, the
// app is active and the reader host is connected.
import { cleanup, computed, effect, signal, untracked, View, type JSX } from "nsh";
import type { BoardFacets, BoardProjectResponse } from "@hoorse/protocol/board";
import { BOARD, boardFacets } from "@hoorse/protocol/board";
import { appDataActive, pollWhileAppDataActive, usePageShown } from "../../../app";
import { useCore, type HostStore } from "../../../core";
import { hostLabel } from "../../hosts";
import { Alert, BookTextProvider, Button, ScrollArea, SegmentedControl, Spinner, UiText } from "../../../ui";
import { BOARD_OUTDATED, boardApi, boardFailure, boardGhNote, type BoardFailure } from "../api";
import { filterProject, trimFilter } from "../filters/apply";
import { BoardFilterChips } from "../filters/chips";
import { BoardNothingMatches } from "../filters/empty";
import { boardFilter, debouncedBoardFilter, isEmptyFilter } from "../filters/state";
import { boardPrefs, updateBoardPrefs } from "../prefs";
import { boardRefreshes, noteProjectRead, rereadWhileStale } from "../store";
import { sessionsByRef, type BoardSession } from "../sessions";
import { ProjectChips } from "./chips";
import { ProjectColumn } from "./column";
import { ProjectLayoutSwitch } from "./layout-switch";
import { filterTotal, foldTodo, groupProject, mergeExpanded, type ProjectColumnModel } from "./model";
import { ProjectTable } from "./table";

function FilterBar(props: {
  compact: boolean;
  login: string | null;
  mineOnly: () => boolean;
  mineTotal: () => number;
  teamTotal: () => number;
  facets: () => BoardFacets | null;
  onChange: (mineOnly: boolean) => void;
}): JSX.Element {
  const value = () => (props.mineOnly() ? "mine" : "team");
  const options = () => [
    { value: "mine", label: `Mine ${props.mineTotal()}`, testID: "project-filter-mine" },
    { value: "team", label: `Team ${props.teamTotal()}`, testID: "project-filter-team" },
  ];
  return (
    <View
      class={props.compact ? "px-3 pt-2" : "flex-row items-center gap-3 px-4 pt-3 pb-1 md:px-5"}
      testID="project-toolbar"
    >
      <SegmentedControl
        size={props.compact ? "md" : "sm"}
        options={options()}
        value={value()}
        onChange={(next) => props.onChange(next === "mine")}
        testID="project-filter"
      />
      {/* The wide toolbar is a row: the filter chips take the room between the Mine/Team control and the layout switch. */}
      <View class={props.compact ? undefined : "min-w-0 flex-1"}>
        <BoardFilterChips facets={props.facets()} login={props.login} />
      </View>
      <ProjectLayoutSwitch compact={props.compact} />
    </View>
  );
}

function ProjectBoard(props: {
  hostId: string;
  compact: boolean;
  data: () => BoardProjectResponse;
  columns: () => ProjectColumnModel[];
  mineOnly: () => boolean;
  onMineOnly: (value: boolean) => void;
  mineTotal: () => number;
  teamTotal: () => number;
  facets: () => BoardFacets | null;
  sessions: () => ReadonlyMap<string, BoardSession[]>;
  selectedOption: () => string | null;
  onSelect: (option: string | null) => void;
  onOpenItem: (ref: string) => void;
  onExpand: (expand: readonly string[]) => void;
}): JSX.Element {
  const activeColumn = () => {
    const columns = props.columns();
    const chosen = props.selectedOption();
    return columns.find((column) => column.column.option === chosen) ?? columns[0];
  };
  // A filter that leaves nothing in the Mine or Team view: say so instead of columns of nothing.
  const listed = () => isEmptyFilter(boardFilter()) || (props.mineOnly() ? props.mineTotal() : props.teamTotal()) > 0;
  return (
    <View class="min-h-0 flex-1 flex-col" testID={props.compact ? "project-phone" : "project-wide"}>
      <FilterBar
        compact={props.compact}
        login={props.data().login}
        mineOnly={props.mineOnly}
        mineTotal={props.mineTotal}
        teamTotal={props.teamTotal}
        facets={props.facets}
        onChange={props.onMineOnly}
      />
      <If when={listed()} else={<BoardNothingMatches />}>
      <If
        when={props.compact}
        else={
          <If
            when={boardPrefs().projectLayout === "table"}
            else={
              <ScrollArea
                horizontal
                class="min-h-0 flex-1"
                contentClass="h-full flex-row items-stretch gap-3 px-4 pb-4 md:px-5"
                testID="project-board"
              >
                <Each of={props.columns()} key={(column) => column.column.option ?? "none"}>
                  {(column) => (
                    <ProjectColumn
                      hostId={props.hostId}
                      column={column()}
                      login={props.data().login}
                      projectUrl={props.data().project?.url}
                      sessions={props.sessions}
                      compact={false}
                      onOpenItem={props.onOpenItem}
                      onExpand={props.onExpand}
                    />
                  )}
                </Each>
              </ScrollArea>
            }
          >
            <ProjectTable
              hostId={props.hostId}
              response={props.data()}
              mineOnly={props.mineOnly()}
              onOpenItem={props.onOpenItem}
              onExpand={props.onExpand}
            />
          </If>
        }
      >
        <ProjectChips columns={props.columns()} selected={props.selectedOption()} onSelect={props.onSelect} />
        <If when={activeColumn()}>
          {(column) => (
            <ProjectColumn
              hostId={props.hostId}
              column={column()}
              login={props.data().login}
              projectUrl={props.data().project?.url}
              sessions={props.sessions}
              compact
              header={false}
              onOpenItem={props.onOpenItem}
              onExpand={props.onExpand}
            />
          )}
        </If>
      </If>
      </If>
    </View>
  );
}

export function ProjectView(props: {
  hostId: string;
  /** "owner/projects/N": the saved project, else the suggested one. */
  project: string;
  compact: boolean;
  onOpenItem: (ref: string) => void;
  onOpenSources: () => void;
}): JSX.Element {
  const core = useCore();
  const shown = usePageShown();
  const response = signal<BoardProjectResponse | null>(null);
  const failure = signal<BoardFailure | null>(null);
  // The `expand` values the answer is read whole for: one column's option, or each of To Do's that was cut.
  const expanded = signal<readonly string[]>([]);
  const selected = signal<string | null | "unset">("unset");
  let lastKey: string | null = null;
  let controller: AbortController | null = null;
  let generation = 0;

  const hostName = () => {
    const host = core.host(props.hostId);
    return host ? hostLabel(host) : props.hostId;
  };
  const active = () => appDataActive() && shown() && (core.host(props.hostId)?.connected() ?? false);
  const mineOnly = () => boardPrefs().mineOnly;
  const sessions = computed(() => sessionsByRef(core));

  const load = (host: HostStore, expand: readonly string[]) => {
    controller?.abort();
    const own = new AbortController();
    controller = own;
    const ticket = ++generation;
    const project = props.project;
    // A filter only to a host that answered `facets` (an older plugin's input schema refuses the key).
    const filter = trimFilter(untracked(debouncedBoardFilter));
    const filtered = untracked(response)?.facets !== undefined && !isEmptyFilter(filter);
    const ask = (value?: string) => ({ project, ...(value === undefined ? {} : { expand: value }), ...(filtered ? { filter } : {}) });
    noteProjectRead(props.hostId, project, { loading: true });
    // `board.project` reads one column whole per request: To Do's cut options take one each, from the host's cache.
    const values: readonly (string | undefined)[] = expand.length === 0 ? [undefined] : expand;
    Promise.all(values.map((value) => boardApi(host).project(ask(value), own.signal)))
      .then((answers) => {
        if (ticket !== generation) return;
        const next = mergeExpanded(answers, expand);
        untracked(() => {
          response.set(next);
          failure.set(null);
          noteProjectRead(props.hostId, project, { ...(next.project ? { info: next.project } : {}), fetched: next.fetched, loading: false });
          // Typed before this answer: it says the host takes a filter, so ask again with it.
          if (!filtered && next.facets !== undefined && !isEmptyFilter(debouncedBoardFilter())) refresh();
        });
      })
      .catch((error) => {
        if (ticket !== generation || own.signal.aborted) return;
        untracked(() => {
          failure.set(boardFailure(error));
          noteProjectRead(props.hostId, project, { loading: false });
        });
      });
  };

  const refresh = (expand: readonly string[] = untracked(() => expanded())) => {
    const host = core.host(props.hostId);
    if (!host) return;
    untracked(() => load(host, expand));
  };

  effect(() => {
    const key = `${props.hostId}\n${props.project}`;
    if (key === lastKey) return;
    const first = lastKey === null;
    lastKey = key;
    if (first) return;
    untracked(() => {
      expanded.set([]);
      response.set(null);
      failure.set(null);
      selected.set("unset");
      refresh();
    });
  });
  // Once on open, every BOARD.pollMs while it shows, and at once when it shows again after longer.
  pollWhileAppDataActive(() => refresh(), BOARD.pollMs, { when: active });
  // The host's last reading of the project (after a restart) is read again in seconds, not at the next poll.
  rereadWhileStale(response, () => refresh(), active);
  // The Board header's Refresh reads the project again too.
  let refreshes = untracked(boardRefreshes);
  effect(() => {
    const next = boardRefreshes();
    if (next === refreshes) return;
    refreshes = next;
    untracked(() => refresh());
  });
  // A settled filter reads again, from the host's cached reading (no GitHub call), once the host answers `facets`.
  let filter = untracked(debouncedBoardFilter);
  effect(() => {
    const next = debouncedBoardFilter();
    if (next === filter) return;
    filter = next;
    if (untracked(response)?.facets !== undefined) untracked(() => refresh());
  });
  cleanup(() => {
    controller?.abort();
    noteProjectRead(props.hostId, untracked(() => props.project), { loading: false });
  });

  // A host that answers `facets` filters itself; an older one's answer is filtered on the device, over the items it sent.
  const shownAnswer = computed(() => {
    const current = response();
    return current && current.facets === undefined ? filterProject(current, boardFilter()) : current;
  });
  const facets = computed(() => {
    const current = response();
    return current ? (current.facets ?? boardFacets(current.items.map((entry) => entry.item))) : null;
  });
  const grouped = computed(() => {
    const current = shownAnswer();
    if (!current || current.gh !== "ok" || current.scope !== "ok") return [];
    return foldTodo(groupProject(current, mineOnly(), expanded()));
  });
  const mineTotal = computed(() => {
    const current = shownAnswer();
    return current ? filterTotal(current.columns, true) : 0;
  });
  const teamTotal = computed(() => {
    const current = shownAnswer();
    return current ? filterTotal(current.columns, false) : 0;
  });
  const selectedOption = (): string | null => {
    const columns = grouped();
    const chosen = selected();
    if (chosen !== "unset" && columns.some((column) => column.column.option === chosen)) return chosen;
    return (columns.find((column) => column.count > 0) ?? columns[0])?.column.option ?? null;
  };
  const onExpand = (expand: readonly string[]) => {
    expanded.set(expand);
    refresh(expand);
  };

  const outdated = () => !response() && failure()?.kind === "outdated";
  const failureState = () => {
    const current = failure();
    if (response() || !current || current.kind === "outdated") return null;
    return current;
  };
  const ghNote = () => {
    const current = response();
    if (!current || current.gh === "ok") return null;
    return boardGhNote(current.gh, hostName());
  };
  const scopeMissing = () => {
    const current = response();
    return Boolean(current && current.gh === "ok" && current.scope === "missing");
  };
  const projectMissing = () => {
    const current = response();
    return current && current.gh === "ok" && current.scope === "ok" && current.project === null
      ? (current.error ?? "Project not found")
      : null;
  };
  const ready = (): BoardProjectResponse | null => {
    const current = shownAnswer();
    if (!current || current.gh !== "ok" || current.scope !== "ok" || current.project === null) return null;
    return current;
  };

  return (
    <BookTextProvider>
      <View
        class="min-h-0 flex-1 flex-col bg-surface0"
        testID={props.compact ? "board-project-compact" : "board-project"}
      >
        <If when={!response() && !failure()}>
          <View class="flex-1 items-center justify-center" testID="project-loading">
            <Spinner />
          </View>
        </If>
        <If when={outdated()}>
          <View class="flex-1 items-center justify-center p-4" testID="project-outdated">
            <UiText size="base" color="foreground-muted" class="text-center">
              {BOARD_OUTDATED}
            </UiText>
          </View>
        </If>
        <If when={failureState()}>
          {(value) => (
            <View class="gap-3 p-4" testID="project-error">
              <Alert variant="error" description={value().message} />
              <View class="flex-row">
                <Button variant="outline" size="sm" onPress={() => refresh()}>
                  Retry
                </Button>
              </View>
            </View>
          )}
        </If>
        <If when={ghNote()}>
          {(note) => (
            <View class="flex-1 items-center justify-center p-4" testID="project-gh-note">
              <UiText size="base" color="foreground-muted" class="text-center">
                {note()}
              </UiText>
            </View>
          )}
        </If>
        <If when={scopeMissing()}>
          <View class="p-4" testID="project-scope-missing">
            <Alert
              variant="warning"
              description={`Add the project scope on ${hostName()}: gh auth refresh -s project`}
            />
          </View>
        </If>
        <If when={projectMissing()}>
          {(message) => (
            <View class="gap-3 p-4" testID="project-error">
              <Alert variant="error" description={message()} />
              <View class="flex-row">
                <Button variant="outline" size="sm" onPress={() => refresh()}>
                  Retry
                </Button>
              </View>
            </View>
          )}
        </If>
        <If when={ready()}>
          {(data) => (
            <ProjectBoard
              hostId={props.hostId}
              compact={props.compact}
              data={() => data()}
              columns={() => grouped()}
              mineOnly={mineOnly}
              onMineOnly={(value) => updateBoardPrefs({ mineOnly: value })}
              mineTotal={() => mineTotal()}
              teamTotal={() => teamTotal()}
              facets={facets}
              sessions={sessions}
              selectedOption={selectedOption}
              onSelect={(option) => selected.set(option)}
              onOpenItem={props.onOpenItem}
              onExpand={onExpand}
            />
          )}
        </If>
      </View>
    </BookTextProvider>
  );
}