// The Work card: Attention, Tasks (the column only), Automations, Links and Repositories sections for a session, drawn in the column,
// in the popover, in the side panel's Work tab and in the phone sheet. Every variant draws its own
// surface (the column has only a hairline on the page; the popover adds the lowest surface fill).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9
import { computed, effect, List, signal, View, type JSX } from "nsh";

import { trustme } from "#trustme";
import type { WorkLink } from "@hoorse/protocol/work";
import { useCore } from "../../core";
import { navigate, useRetainedPanelActive } from "../../app";
import { Alert, AnswerDialog, Button, Icon, Pressable, ScrollArea, cx } from "../../ui";
import { controlSizing } from "../../ui/mobile/sizing";
import { jumpToNeed, openCheckout, openRepositoryUrl } from "./actions";
import { taskCompleted } from "../timeline";
import type { SessionTasks } from "../composer";
import { sectionCollapsed, toggleLinkUnfolded, toggleSectionCollapsed, unfoldedLinks, workCardStateReady, type WorkSection } from "./card-state";
import { AutomationRow } from "./automation-row";
import type { WorkAutomation } from "./automations";
import type { Need } from "./needs";
import { workModel, type WorkModel } from "./store";
import { LinkRow } from "./link-row";
import { NeedRow } from "./need-row";
import { RepoRows } from "./repo-rows";
import { TaskRow } from "./task-row";
import { WorkText } from "./text";
import { repositoryHeading } from "./format";

export type WorkVariant = "column" | "popover" | "tab" | "sheet";

export interface WorkCardProps {
  hostId: string;
  sessionId: string;
  variant: WorkVariant;
  /** Called before a jump (the phone sheet closes; the popover closes). */
  onNavigate?: () => void;
  /**
   * The session's task list, drawn as the Tasks section after Attention. Only the column passes it, on a wide window,
   * where the composer leaves its Tasks pill out; the popover, the tab and the sheet never list tasks.
   */
  tasks?: SessionTasks;
}

/**
 * The section label row: 26 pt tall (44 on touch), padding 0 8, label xs medium muted; right count/note xs tabular. It
 * collapses the section, as a sidebar status group's header does: a chevron after the label while hovered, and always while
 * collapsed.
 * The choice is kept for every session's card on this device (card-state.ts).
 */
function SectionHeader(props: { section: WorkSection; label: string; note?: string; touch: boolean }): JSX.Element {
  const hovered = signal(false);
  const collapsed = () => sectionCollapsed(props.section);
  return (
    <Pressable
      class={cx(
        "flex-row items-center gap-[6px] rounded-(--radius-control) px-[8px] hover:bg-interaction-highlight active:bg-interaction-highlight",
        props.touch ? "min-h-[44px]" : "h-[26px]",
      )}
      focusRing="inside"
      accessibilityLabel={props.label}
      accessibilityState={{ expanded: !collapsed() }}
      testID={`work-section-${props.section}`}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={() => toggleSectionCollapsed(props.section)}
    >
      <WorkText size="xs" weight="medium" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink">
        {props.label}
      </WorkText>
      <If when={collapsed() || hovered()}>
        <Icon name={collapsed() ? "chevron-right" : "chevron-down"} size={12} color="foreground-muted" />
      </If>
      <If when={props.note}>
        {(note) => (
          <WorkText size="xs" color="foreground-muted" numberOfLines={1} class="ml-auto" style={{ fontVariant: ["tabular-nums"] }}>
            {note()}
          </WorkText>
        )}
      </If>
    </Pressable>
  );
}

/** The gh footer: a 6 pt dot and GH_NOTE[gh], xs muted. The same row says the last read failed (`stale`). */
function GhFooter(props: { note: string; testID?: string }): JSX.Element {
  return (
    <View class="flex-row items-center gap-[6px] px-[8px] pt-[6px] pb-[2px]" testID={props.testID ?? "work-gh-note"}>
      <View class="size-[6px] shrink-0 rounded-(--radius-round) bg-foreground-muted" />
      <WorkText size="xs" color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
        {props.note}
      </WorkText>
    </View>
  );
}

/** The Tasks section: done over all as its note (the pill's "3/7 tasks"), the rows, and the read's error with Retry. */
function TaskSection(props: { tasks: SessionTasks; touch: boolean }): JSX.Element {
  const list = () => props.tasks.tasks() ?? [];
  const note = () => (list().length ? `${list().filter(taskCompleted).length}/${list().length}` : "unavailable");
  return (
    <View class="flex-col" testID="work-tasks">
      <SectionHeader section="tasks" label="Tasks" note={note()} touch={props.touch} />
      <If when={!sectionCollapsed("tasks")}>
        <If when={props.tasks.error()}>
          {(error) => (
            <View class="px-[2px] pb-[4px]">
              <Alert variant="error" description={error()}>
                <Button onPress={props.tasks.retry}>Retry</Button>
              </Alert>
            </View>
          )}
        </If>
        <Each of={[...list()]}>{(task) => <TaskRow task={task()} touch={props.touch} />}</Each>
      </If>
    </View>
  );
}

/** A nested link's parent title (the row trims the shared prefix). */
function parentTitleOf(link: WorkLink, links: readonly WorkLink[]): string {
  if (!link.parent) return "";
  return links.find((candidate) => candidate.ref === link.parent)?.title ?? "";
}

/** The card's body. */
function WorkBody(props: { hostId: string; sessionId: string; variant: WorkVariant; onNavigate?: () => void; tasks?: SessionTasks }): JSX.Element {
  const core = useCore();
  const model = (): WorkModel => {
    const host = core.host(props.hostId);
    return host ? workModel(host, props.sessionId) : emptyWork();
  };
  const active = useRetainedPanelActive();
  // Touch sizing on the phone sheet (the mockup's .touch), and wherever touch is the primary pointer.
  const touch = () => props.variant === "sheet" || controlSizing() === "touch";
  /** Which links are unfolded: kept per session on this device (card-state.ts), so a remount keeps them. */
  const unfolded = () => unfoldedLinks(props.hostId, props.sessionId);
  const moreOpen = signal(false);
  const toggleLink = (ref: string) => toggleLinkUnfolded(props.hostId, props.sessionId, ref);
  effect(() => {
    // A retained tab that is hidden does not poll `work.state`.
    if (props.variant === "tab" && !active()) return;
    return model().show();
  });
  effect(() => {
    model().observe();
  });
  const leaves = () => props.onNavigate?.();
  /** The session's side-panel scope: its folder is the session record's location.directory (as the turn actions read it). */
  const scope = () => ({
    hostId: props.hostId,
    folder: core.host(props.hostId)?.session(props.sessionId)?.location.directory ?? "",
    sessionId: props.sessionId,
  });
  // Memos of this body (the shared model derives with plain accessors, store.ts).
  const needs = computed(() => model().needs());
  const links = computed(() => model().links());
  const automations = computed(() => model().automations());
  const state = () => model().state();
  const repo = () => state()?.repo ?? null;
  const ghNote = () => model().ghNote();
  const hasNeeds = () => needs().length > 0;
  const hasLinks = () => links().length > 0;
  const hasAutomations = () => automations().length > 0;
  const hasRepo = () => repo() !== null;
  const surface = () => {
    // The tab and the sheet sit in a side-panel body that lays its child out as a row (the retained body's inline display:flex
    // drops NSH's column default), and a row item with an auto basis is as wide as its content: a need title or a commit
    // subject wider than the panel would widen the whole card past it, taking the dismiss ✓ and the section counts with it.
    // w-full holds the card to the panel's width, so the rows ellipsize.
    if (props.variant === "tab" || props.variant === "sheet") return "grow w-full";
    // The column sits on the page: no fill of its own, only the hairline. The popover floats over the transcript, so it
    // keeps the lowest surface that still separates it from the page, inside the same hairline, and no shadow.
    // The popover is 240 pt; the column fills its slot, whose width the shell sets (workCardWidth).
    return cx(
      "min-h-0 shrink rounded-(--radius-legacy-10) border border-border-over-page",
      props.variant === "popover" ? "w-[240px] bg-surface1" : "w-full bg-surface0",
    );
  };
  const padding = () => (props.variant === "tab" || props.variant === "sheet" ? "px-[10px] py-[6px]" : "p-[6px]");
  const jump = (need: Parameters<typeof jumpToNeed>[2]) => {
    leaves();
    jumpToNeed(props.hostId, props.sessionId, need);
  };
  /** The item being answered, kept while the dialog closes so its title doesn't blank mid-exit. */
  const answering = signal<Need | null>(null);
  const answerOpen = signal(false);
  const openAnswer = (need: Need) => {
    answering.set(need);
    answerOpen.set(true);
  };
  const openLinkUrl = (url: string) => {
    leaves();
    openRepositoryUrl(url);
  };
  const openLinkOnBoard = (link: WorkLink) => {
    leaves();
    navigate({ kind: "board", item: link.ref });
  };
  /** Opens the Automations screen on the host, with the session that created it (so its rows are the ones listed here), on Done for a finished one. */
  const openAutomation = ({ automation }: WorkAutomation) => {
    leaves();
    navigate({
      kind: "host-automations",
      hostId: props.hostId,
      ...(automation.sessionID ? { sessionId: automation.sessionID } : {}),
      ...(automation.status === "done" ? { status: "ended" as const } : {}),
    });
  };
  const creatorTitle = ({ automation, origin }: WorkAutomation) =>
    origin === "own" || !automation.sessionID ? undefined : core.host(props.hostId)?.session(automation.sessionID)?.title;
  const repoHeading = () => {
    const value = repo();
    return value ? repositoryHeading(value) : { title: "", note: null };
  };
  return (
    <ScrollArea
      class={surface()}
      contentClass={cx("flex-col gap-[6px]", padding())}
      testID="work-card"
    >
      <If when={hasNeeds()}>
        <If when={!sectionCollapsed("attention")} else={<SectionHeader section="attention" label="Attention" note={String(needs().length)} touch={touch()} />}>
        <List
          viewport="parent"
          each={needs()}
          keyExtractor={(need) => need.key}
          estimatedItemSize={28}
          header={<SectionHeader section="attention" label="Attention" note={String(needs().length)} touch={touch()} />}
          testID="work-needs-list"
        >
          {(need) => (
            <NeedRow
              need={need()}
              touch={touch()}
              respond={model().canRespond()}
              surface={props.variant === "popover" ? "surface1" : "surface0"}
              onJump={() => jump(need())}
              onDismiss={() => void model().resolve(need())}
              onAnswer={() => openAnswer(need())}
            />
          )}
        </List>
        </If>
      </If>
      <If when={props.tasks?.visible()}>
        <TaskSection tasks={props.tasks!} touch={touch()} />
      </If>
      <If when={hasAutomations()}>
        <View class="flex-col" testID="work-automations">
          <SectionHeader section="automations" label="Automations" note={String(automations().length)} touch={touch()} />
          <If when={!sectionCollapsed("automations")}>
            <Each of={[...automations()]} key={(item) => item.automation.id}>
              {(item) => <AutomationRow item={item()} creator={creatorTitle(item())} touch={touch()} onOpen={() => openAutomation(item())} />}
            </Each>
          </If>
        </View>
      </If>
      <If when={hasLinks()}>
        <If when={!sectionCollapsed("links")} else={<SectionHeader section="links" label="Links" note={String(links().length)} touch={touch()} />}>
        <List
          viewport="parent"
          each={links()}
          keyExtractor={(link) => link.ref}
          estimatedItemSize={28}
          header={<SectionHeader section="links" label="Links" touch={touch()} />}
          testID="work-links-list"
        >
          {(link) => (
            <LinkRow
              link={link()}
              links={links()}
              parentTitle={parentTitleOf(link(), links())}
              rootRef={links()[0]?.ref ?? link().ref}
              state={state()}
              open={unfolded().has(link().ref)}
              touch={touch()}
              onToggle={() => toggleLink(link().ref)}
              onOpenBoard={trustme === null ? openLinkOnBoard : undefined}
              onOpenUrl={openLinkUrl}
            />
          )}
        </List>
        </If>
      </If>
      <If when={hasRepo()}>
        <View class="flex-col" testID="work-repo-section">
          <SectionHeader section="repository" label={repoHeading().title} note={repoHeading().note ?? ""} touch={touch()} />
          <If when={!sectionCollapsed("repository")}>
          <RepoRows
            repo={() => repo() as NonNullable<ReturnType<typeof repo>>}
            state={state}
            touch={touch}
            moreOpen={() => moreOpen()}
            onToggleMore={() => moreOpen.set(!moreOpen())}
            onOpenRepository={(checkout) => openCheckout(scope(), checkout)}
          />
          </If>
        </View>
      </If>
      <If when={ghNote()}>{(note) => <GhFooter note={note()} />}</If>
      <If when={model().stale()}>
        <GhFooter note="Out of date, trying again" testID="work-stale-note" />
      </If>
      <AnswerDialog
        open={answerOpen()}
        title={answering()?.title ?? "Answer"}
        onClose={() => answerOpen.set(false)}
        onSubmit={(text) => model().answer(answering()!, text)}
        testID="work-answer"
      />
    </ScrollArea>
  );
}

/** The no-op model of a session whose host is not there. */
function emptyWork(): WorkModel {
  return {
    record: () => null,
    needs: () => [],
    links: () => [],
    state: () => null,
    stale: () => false,
    ghNote: () => null,
    automations: () => [],
    count: () => 0,
    hasContent: () => false,
    resolve: async () => {},
    answer: async () => {},
    canRespond: () => false,
    status: () => undefined,
    refresh: async () => {},
    show: () => () => {},
    visible: () => false,
    observe: () => {},
  };
}

/** The Work card for a session in the given placement. Renders nothing when there is no content (and, in the column, no tasks). */
export function WorkCard(props: WorkCardProps): JSX.Element {
  const core = useCore();
  const model = (): WorkModel => {
    const host = core.host(props.hostId);
    return host ? workModel(host, props.sessionId) : emptyWork();
  };
  return (
    <If when={(model().hasContent() || !!props.tasks?.visible()) && workCardStateReady()}>
      <WorkBody hostId={props.hostId} sessionId={props.sessionId} variant={props.variant} onNavigate={props.onNavigate} tasks={props.tasks} />
    </If>
  );
}
