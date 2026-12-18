// The Board screen (PLAN §2 B): the header with the view switch, Sources, Open on GitHub and "Updated 1m ago" with
// Refresh; My work (with the Today rail from 1100 pt of main width) or the Project view; and an open item: a page in
// place of the list from 600 pt, a sheet over the list below. My work reads every 60 s while this page shows and the
// app is active (PLAN §1.7), once on open and on Refresh.
import { computed, effect, signal, untracked, View } from "nsh";
import {
  appDataActive,
  back,
  canGoBack,
  CompactHeader,
  isCompact,
  navigate,
  PageShownWhile,
  pollWhileAppDataActive,
  ScreenHeader,
  ScreenTitle,
  SidebarMenuToggle,
  usePageShown,
  type RouteOf,
} from "../../app";
import { history } from "../../app/navigation/router";
import { describeTimeAgo, nowMinute, useCore } from "../../core";
import { Alert, BookTextProvider, Button, Icon, IconButton, SegmentedControl, Spinner, UiText, type IconName } from "../../ui";
import type { BoardView } from "../../app/navigation/routes";
import { openRepositoryUrl } from "../work/actions";
import { boardFacets } from "@hoorse/protocol/board";
import { BOARD_OUTDATED, boardGhNote } from "./api";
import { BoardFilterChips } from "./filters/chips";
import { BoardSearchButton, BoardSearchField } from "./filters/search";
import { BoardItemPage } from "./item/page";
import { promoteNeeds, needsCount } from "./mine";
import { MineList } from "./mine/list";
import { TODAY_RAIL_MIN_WIDTH, TodayRail } from "./mine/rail";
import { boardPrefs, updateBoardPrefs } from "./prefs";
import { ProjectView } from "./project/view";
import { pullsSubtitle } from "./pulls/model";
import { PullsView } from "./pulls/view";
import { SessionsView } from "./sessions-board/view";
import { sessionsByRef } from "./sessions";
import { OwnersLine } from "./owners-line";
import { SourcesSheet } from "./sources/sheet";
import {
  BOARD_POLL_MS,
  boardProject,
  boardReaderHost,
  mineReading,
  probeRefreshingHosts,
  readMine,
  projectInfo,
  pullsRepoCount,
  readSources,
  refreshBoard,
  rereadWhileStale,
  sourcesReading,
} from "./store";

type BoardRoute = RouteOf<"board">;

/**
 * The view switch's segments, in order. A view joins the switch once its slice has landed (`shown`); until then its
 * route still opens it, for the slice's own tests. The phone drops the icons once more than two show (PLAN-v2 §1.13).
 */
/** The main width under which the wide header shortens its view switch and Refresh (see narrowHeader). */
const NARROW_HEADER_WIDTH = 760;

const VIEWS: readonly { value: BoardView; label: string; phone: string; icon: IconName; shown: boolean }[] = [
  { value: "mine", label: "My work", phone: "My work", icon: "list", shown: true },
  { value: "project", label: "Project", phone: "Project", icon: "square-kanban", shown: true },
  { value: "sessions", label: "Sessions", phone: "Sessions", icon: "message-square", shown: true },
  { value: "pulls", label: "Pull requests", phone: "PRs", icon: "git-pull-request", shown: true },
];

/** A view's name as the phone's header says it under "Board". */
function viewLabel(view: BoardView): string {
  return VIEWS.find((entry) => entry.value === view)?.label ?? "";
}

/** Where Open on GitHub goes from My work: the viewer's open pull requests. */
const GITHUB_MINE_URL = "https://github.com/pulls";

/** A project source's GitHub page: `owner/projects/N` under the owner (GitHub sends a user's on to theirs). */
export function projectUrl(project: string): string {
  const [owner, , number] = project.split("/");
  return `https://github.com/orgs/${owner}/projects/${number}`;
}

export function BoardScreen(props: { route: BoardRoute }) {
  const core = useCore();
  const shown = usePageShown();
  probeRefreshingHosts(core);
  const host = computed(() => boardReaderHost(core));
  const hostId = () => host()?.id ?? null;
  const view = (): BoardView => props.route.view ?? boardPrefs().view;
  const sourcesOpen = signal(false);
  const width = signal(0);
  // Four views and the actions run over the title below this main width: the switch takes the phone's short names
  // without icons, and Refresh drops its "Updated" text.
  const narrowHeader = () => width() > 0 && width() < NARROW_HEADER_WIDTH;

  // Once on open, and again when the reader host changes.
  effect(() => {
    const reader = host();
    if (!reader) return;
    untracked(() => {
      void readSources(reader);
      void readMine(reader);
    });
  });
  // My work's 60 s poll, only while it shows (the Project view and the item page read their own). Coming back after
  // more than 60 s reads at once; a read in flight (the one on open) is joined, not repeated.
  const mineShows = () => shown() && host() !== null && view() === "mine" && !(props.route.item && !isCompact());
  const rereadMine = () => {
    const reader = untracked(host);
    return reader ? readMine(reader) : undefined;
  };
  pollWhileAppDataActive(rereadMine, BOARD_POLL_MS, { when: mineShows });
  // The host's last reading (after a restart) is read again in seconds, not at the next poll.
  rereadWhileStale(() => mineReading(hostId())?.value, rereadMine, () => appDataActive() && mineShows());

  const mine = () => mineReading(hostId());
  const index = computed(() => sessionsByRef(core));
  const items = computed(() => promoteNeeds(mine()?.value?.entries ?? [], index()));
  const needs = () => needsCount(items());
  const project = () => (props.route.project ?? boardProject(hostId()));

  const setView = (next: BoardView) => {
    updateBoardPrefs({ view: next });
    navigate({ kind: "board", view: next }, { replace: true });
  };
  const openItem = (ref: string) => navigate({ kind: "board", ...(props.route.view ? { view: props.route.view } : {}), item: ref });
  const closeItem = () => {
    const list = history();
    const below = list[list.length - 2];
    if (canGoBack() && below?.kind === "board" && !below.item) back();
    else {
      const { item: _item, ...rest } = props.route;
      navigate(rest, { replace: true });
    }
  };
  const refresh = () => {
    const reader = host();
    if (reader) void refreshBoard(reader);
  };
  const githubUrl = () => (view() === "project" && project() ? projectUrl(project()!) : GITHUB_MINE_URL);
  // The project's title once the Project view has an answer; until then its owner, from the source.
  const info = () => projectInfo(hostId(), project());
  const projectOwner = () => project()?.split("/")[0] ?? "";
  const subtitle = () => {
    if (view() === "project") {
      const known = info();
      return known ? `${known.title} · ${known.owner}` : projectOwner();
    }
    if (view() === "sessions") return "Your sessions and the issues and pull requests they link";
    if (view() === "pulls") return pullsSubtitle(pullsRepoCount(hostId()));
    const repos = mine()?.value?.repos;
    const tail = repos ? ` · ${repos} ${repos === 1 ? "repository" : "repositories"}` : "";
    return "Assigned to you, your pull requests and your reviews" + tail;
  };
  const compactProjectTitle = () => {
    const known = info();
    if (known) return `${known.title} · ${boardPrefs().mineOnly ? "Mine" : "Team"}`;
    return projectOwner() || "Project";
  };
  const viewOptions = (compact: boolean) => {
    const shown = VIEWS.filter((entry) => entry.shown);
    const icons = !compact || shown.length <= 2;
    return shown.map((entry) => {
      const name = compact ? entry.phone : entry.label;
      return {
        value: entry.value,
        label: entry.value === "mine" && needs() > 0 ? `${name} ${needs()}` : name,
        ...(icons ? { icon: entry.icon } : {}),
        testID: `board-view-${entry.value}`,
      };
    });
  };
  const updated = (short = false) => (
    <View
      role="button"
      focusable
      accessibilityLabel="Refresh"
      class="flex-row items-center gap-1 rounded-(--radius-control) px-1 py-1"
      testID="board-refresh"
      onPress={refresh}
    >
      <If when={!mine()?.loading} else={<Spinner size={12} color="foreground-muted" />}>
        <Icon name="refresh-cw" size={12} color="foreground-muted" />
      </If>
      <If when={!short}>
        <UiText size="xs" color="foreground-muted" testID="board-updated">
          {mine()?.at ? `Updated ${describeTimeAgo(mine()!.at, nowMinute()).label}` : "Updating…"}
        </UiText>
      </If>
    </View>
  );
  const wideItem = () => (!isCompact() && props.route.item ? props.route.item : null);
  const rail = () => !isCompact() && view() === "mine" && width() >= TODAY_RAIL_MIN_WIDTH && !!mine()?.value?.entries.length;

  return (
    <BookTextProvider>
      <View class="flex-1 bg-surface0" testID="board-screen">
        {/* An open item covers the list on wide without unmounting it, so closing the item finds the list where it was. */}
        <View class="min-h-0 flex-1" style={wideItem() ? { display: "none" } : undefined} testID="board-list-page">
          <PageShownWhile shown={() => !wideItem()}>
            <>
              <If
                when={isCompact()}
                else={
                  <ScreenHeader
                    testID="board-header"
                    left={
                      <>
                        <SidebarMenuToggle />
                        {/* The title never shrinks: the subtitle gives up its room first. */}
                        <View class="shrink-0">
                          <ScreenTitle testID="board-title">Board</ScreenTitle>
                        </View>
                        <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink" testID="board-subtitle">
                          {subtitle()}
                        </UiText>
                      </>
                    }
                    right={
                      <>
                        <If when={!rail()}>{updated(narrowHeader())}</If>
                        <SegmentedControl size="sm" value={view()} onChange={setView} options={viewOptions(narrowHeader())} testID="board-view" />
                        <BoardSearchButton view={view()} compact={false} />
                        <IconButton icon="sliders-horizontal" accessibilityLabel="Sources" tooltip="Sources" testID="board-sources-button" onPress={() => sourcesOpen.set(true)} />
                        <IconButton icon="external-link" accessibilityLabel="Open on GitHub" tooltip="Open on GitHub" testID="board-github" onPress={() => openRepositoryUrl(githubUrl())} />
                      </>
                    }
                  />
                }
              >
                <CompactHeader
                  navigation="menu"
                  title="Board"
                  titleTestID="board-title"
                  subtitle={
                    <UiText size="sm" color="foreground-muted" numberOfLines={1} testID="board-subtitle">
                      {view() === "project" ? compactProjectTitle() : viewLabel(view())}
                    </UiText>
                  }
                  actions={
                    <>
                      <BoardSearchButton view={view()} compact />
                      <IconButton icon="sliders-horizontal" accessibilityLabel="Sources" testID="board-sources-button" onPress={() => sourcesOpen.set(true)} />
                    </>
                  }
                />
                <View class="flex-row items-center px-3 pb-2" testID="board-chips">
                  <SegmentedControl size="md" value={view()} onChange={setView} options={viewOptions(true)} testID="board-view" />
                </View>
              </If>
              <View class="min-h-0 flex-1 flex-row" onLayout={(event) => width.set(event.bounds.size.width)}>
                {/* The search field opens over the list only: the Today rail keeps its place. */}
                <View class="min-w-0 flex-1">
                  <BoardSearchField view={view()} compact={isCompact()} />
                  <If when={view() === "mine"}>
                    <MineTab hostId={hostId()} hostName={host()?.name() ?? ""} items={items()} compact={isCompact()} onOpen={openItem} />
                  </If>
                  <If when={view() === "project"}>
                    <ProjectTab
                      hostId={hostId()}
                      project={project()}
                      loading={!sourcesReading(hostId())?.at}
                      compact={isCompact()}
                      onOpenItem={openItem}
                      onOpenSources={() => sourcesOpen.set(true)}
                    />
                  </If>
                  <If when={view() === "sessions"}>
                    <If when={hostId()} else={<NoHost />}>
                      {(id) => <SessionsView hostId={id()} compact={isCompact()} />}
                    </If>
                  </If>
                  <If when={view() === "pulls"}>
                    <If when={hostId()} else={<NoHost />}>
                      {(id) => <PullsView hostId={id()} compact={isCompact()} />}
                    </If>
                  </If>
                </View>
                <If when={rail()}>
                  <TodayRail items={items()} login={mine()?.value?.login ?? null} updated={updated()} onOpen={openItem} />
                </If>
              </View>
            </>
          </PageShownWhile>
        </View>
        <If when={wideItem()}>
          {(ref) => (
            <View class="min-h-0 flex-1" testID="board-item-slot">
              <BoardItemPage hostId={hostId() ?? ""} itemRef={ref()} presentation="page" onClose={closeItem} />
            </View>
          )}
        </If>
        <If when={isCompact() ? props.route.item : undefined}>
          {(ref) => <BoardItemPage hostId={hostId() ?? ""} itemRef={ref()} presentation="sheet" onClose={closeItem} />}
        </If>
        <SourcesSheet
          open={sourcesOpen()}
          onClose={() => {
            sourcesOpen.set(false);
            const reader = host();
            if (reader) void readSources(reader);
          }}
        />
      </View>
    </BookTextProvider>
  );
}

/** A muted line where the content goes (an older host, gh unable to read). */
function Note(props: { text: string; testID: string }) {
  return (
    <View class="px-6 pt-6">
      <UiText size="sm" color="foreground-muted" testID={props.testID}>
        {props.text}
      </UiText>
    </View>
  );
}

function NoHost() {
  return (
    <View class="px-6 pt-6">
      <Alert description="Connect a host to see the Board" variant="info" testID="board-no-host" />
    </View>
  );
}

function Loading(props: { testID: string }) {
  return (
    <View class="items-center pt-10" testID={props.testID}>
      <Spinner color="foreground-muted" />
    </View>
  );
}

function MineTab(props: { hostId: string | null; hostName: string; items: ReturnType<typeof promoteNeeds>; compact: boolean; onOpen: (ref: string) => void }) {
  const reading = () => mineReading(props.hostId);
  const gh = () => reading()?.value?.gh ?? "ok";
  const state = () => {
    const current = reading();
    if (!props.hostId) return "no-host" as const;
    if (current?.failure?.kind === "outdated") return "outdated" as const;
    if (!current?.value) return current?.failure ? ("error" as const) : ("loading" as const);
    if (gh() !== "ok") return "gh" as const;
    return props.items.length ? ("list" as const) : ("empty" as const);
  };
  // My work's facets come from the items on the device (slice F's chips list them).
  const facets = computed(() => boardFacets(props.items.map((item) => item.entry.item)));
  const errorText = () => {
    const failure = reading()?.failure;
    return failure && failure.kind !== "outdated" ? failure.message : (reading()?.value?.error ?? "");
  };
  return (
    <View class="flex-1" testID="board-mine">
      <If when={state() === "no-host"}>
        <NoHost />
      </If>
      <If when={state() === "outdated"}>
        <Note text={BOARD_OUTDATED} testID="board-outdated" />
      </If>
      <If when={state() === "loading"}>
        <Loading testID="board-loading" />
      </If>
      <If when={state() === "error"}>
        <View class="px-6 pt-6">
          <Alert title="Couldn't read the Board" description={errorText()} variant="warning" testID="board-error" />
        </View>
      </If>
      <If when={state() === "gh"}>
        <Note text={boardGhNote(gh(), props.hostName) ?? ""} testID="board-gh" />
      </If>
      <If when={state() === "empty"}>
        <>
          <Note text="Nothing assigned to you, no open pull requests and no reviews" testID="board-mine-empty" />
          <View class="px-6 pt-2">
            <OwnersLine owners={sourcesReading(props.hostId)?.value?.owners} testID="board-mine-owners" />
          </View>
        </>
      </If>
      <If when={state() === "list"}>
        <BoardFilterChips view="mine" facets={facets()} />
        <MineList hostId={props.hostId ?? ""} items={props.items} login={reading()?.value?.login ?? null} compact={props.compact} onOpen={props.onOpen} />
      </If>
    </View>
  );
}

function ProjectTab(props: {
  hostId: string | null;
  project: string | null;
  loading: boolean;
  compact: boolean;
  onOpenItem: (ref: string) => void;
  onOpenSources: () => void;
}) {
  const state = () => {
    if (!props.hostId) return "no-host" as const;
    if (sourcesReading(props.hostId)?.failure?.kind === "outdated") return "outdated" as const;
    if (props.project) return "project" as const;
    return props.loading ? ("loading" as const) : ("empty" as const);
  };
  // One ProjectView per host and project: another project is another view (its own reads and filter).
  const shown = () => (state() === "project" && props.hostId && props.project ? [`${props.hostId} ${props.project}`] : []);
  return (
    <View class="flex-1" testID="board-project-tab">
      <If when={state() === "no-host"}>
        <NoHost />
      </If>
      <If when={state() === "outdated"}>
        <Note text={BOARD_OUTDATED} testID="board-outdated" />
      </If>
      <Each of={shown()}>
        {() => (
          <ProjectView
            hostId={untracked(() => props.hostId!)}
            project={untracked(() => props.project!)}
            compact={props.compact}
            onOpenItem={props.onOpenItem}
            onOpenSources={props.onOpenSources}
          />
        )}
      </Each>
      <If when={state() === "loading"}>
        <Loading testID="board-project-loading" />
      </If>
      <If when={state() === "empty"}>
        <View class="items-start gap-3 px-6 pt-6" testID="board-project-empty">
          <UiText size="sm" color="foreground-muted">
            No GitHub project yet. Choose one in Sources.
          </UiText>
          <Button variant="outline" size="sm" testID="board-project-choose" onPress={props.onOpenSources}>
            Choose a project…
          </Button>
        </View>
      </If>
    </View>
  );
}