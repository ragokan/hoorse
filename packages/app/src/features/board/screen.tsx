// The Board screen (PLAN §2 B): one GitHub project's Status columns or Table, under a header with Search, Sources,
// Open on GitHub and "Updated 1m ago" with Refresh; and an open item: a page in place of the list from 600 pt, a sheet
// over the list below. The Project view reads and polls itself (`project/view.tsx`).
import { computed, effect, signal, untracked, View } from "nsh";
import {
  back,
  canGoBack,
  CompactHeader,
  isCompact,
  navigate,
  PageShownWhile,
  ScreenHeader,
  ScreenTitle,
  SidebarMenuToggle,
  type RouteOf,
} from "../../app";
import { history } from "../../app/navigation/router";
import { describeTimeAgo, nowMinute, useCore } from "../../core";
import { Alert, BookTextProvider, Button, Icon, IconButton, Spinner, UiText } from "../../ui";
import { openRepositoryUrl } from "../work/actions";
import { BOARD_OUTDATED } from "./api";
import { BoardSearchButton, BoardSearchField } from "./filters/search";
import { BoardItemPage } from "./item/page";
import { boardPrefs } from "./prefs";
import { ProjectView } from "./project/view";
import { SourcesSheet } from "./sources/sheet";
import { boardProject, boardReaderHost, projectRead, readSources, refreshBoard, sourcesReading } from "./store";

type BoardRoute = RouteOf<"board">;

/** A project source's GitHub page: `owner/projects/N` under the owner (GitHub sends a user's on to theirs). */
export function projectUrl(project: string): string {
  const [owner, , number] = project.split("/");
  return `https://github.com/orgs/${owner}/projects/${number}`;
}

export function BoardScreen(props: { route: BoardRoute }) {
  const core = useCore();
  const host = computed(() => boardReaderHost(core));
  const hostId = () => host()?.id ?? null;
  const sourcesOpen = signal(false);

  // Once on open, and again when the reader host changes.
  effect(() => {
    const reader = host();
    if (!reader) return;
    untracked(() => void readSources(reader));
  });

  const project = () => props.route.project ?? boardProject(hostId());
  // The Project view's last answer: the project's title and owner, when GitHub was read, and a read in flight.
  const read = () => projectRead(hostId(), project());

  const openItem = (ref: string) => navigate({ kind: "board", item: ref });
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
  // The project's title once the Project view has an answer; until then its owner, from the source.
  const projectOwner = () => project()?.split("/")[0] ?? "";
  const subtitle = () => {
    const known = read()?.info;
    return known ? `${known.title} · ${known.owner}` : projectOwner();
  };
  const compactTitle = () => {
    const known = read()?.info;
    if (known) return `${known.title} · ${boardPrefs().mineOnly ? "Mine" : "Team"}`;
    return projectOwner() || "Project";
  };
  const updated = () => (
    <View
      role="button"
      focusable
      accessibilityLabel="Refresh"
      class="flex-row items-center gap-1 rounded-(--radius-control) px-1 py-1"
      testID="board-refresh"
      onPress={refresh}
    >
      <If when={!read()?.loading} else={<Spinner size={12} color="foreground-muted" />}>
        <Icon name="refresh-cw" size={12} color="foreground-muted" />
      </If>
      <UiText size="xs" color="foreground-muted" testID="board-updated">
        {read()?.fetched ? `Updated ${describeTimeAgo(read()!.fetched, nowMinute()).label}` : "Updating…"}
      </UiText>
    </View>
  );
  const wideItem = () => (!isCompact() && props.route.item ? props.route.item : null);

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
                        <If when={project()}>{updated()}</If>
                        <BoardSearchButton />
                        <IconButton icon="sliders-horizontal" accessibilityLabel="Sources" tooltip="Sources" testID="board-sources-button" onPress={() => sourcesOpen.set(true)} />
                        <If when={project()}>
                          {(source) => (
                            <IconButton
                              icon="external-link"
                              accessibilityLabel="Open on GitHub"
                              tooltip="Open on GitHub"
                              testID="board-github"
                              onPress={() => openRepositoryUrl(projectUrl(source()))}
                            />
                          )}
                        </If>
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
                      {compactTitle()}
                    </UiText>
                  }
                  actions={
                    <>
                      <BoardSearchButton />
                      <IconButton icon="sliders-horizontal" accessibilityLabel="Sources" testID="board-sources-button" onPress={() => sourcesOpen.set(true)} />
                    </>
                  }
                />
              </If>
              <View class="min-h-0 flex-1">
                <BoardSearchField compact={isCompact()} />
                <ProjectTab
                  hostId={hostId()}
                  project={project()}
                  loading={!sourcesReading(hostId())?.at}
                  compact={isCompact()}
                  onOpenItem={openItem}
                  onOpenSources={() => sourcesOpen.set(true)}
                />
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