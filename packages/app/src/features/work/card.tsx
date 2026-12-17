// The Work card: Needs you, Links and Repositories sections for a session, drawn in the column,
// in the popover, in the side panel's Work tab and in the phone sheet. Every variant draws its own
// surface (the column has only a hairline on the page; the popover adds the lowest surface fill).
//   Contract: ~/.local/state/hoorse/work-card/INTERFACES.md §9
import { computed, effect, List, signal, View, type JSX } from "nsh";

import type { WorkLink } from "@hoorse/protocol/work";
import { useCore } from "../../core";
import { useRetainedPanelActive } from "../../app";
import { ScrollArea, UiText, cx } from "../../ui";
import { controlSizing } from "../../ui/mobile/sizing";
import { jumpToNeed, openCheckout, openRepositoryUrl } from "./actions";
import { jumpToMessage } from "../timeline";
import { toggleLinkUnfolded, unfoldedLinks, workCardStateReady } from "./card-state";
import { workModel, type WorkModel } from "./store";
import { LinkRow } from "./link-row";
import { NeedRow } from "./need-row";
import { RepoRows } from "./repo-rows";
import { repositoryHeading } from "./format";

export type WorkVariant = "column" | "popover" | "tab" | "sheet";

export interface WorkCardProps {
  hostId: string;
  sessionId: string;
  variant: WorkVariant;
  /** Called before a jump (the phone sheet closes; the popover closes). */
  onNavigate?: () => void;
}

/** The section label row: 26 pt tall, padding 0 8, label 12 pt medium muted; right count/note 12 pt tabular. */
function SectionHeader(props: { label: string; note?: string }): JSX.Element {
  return (
    <View class="h-[26px] flex-row items-center gap-[6px] px-[8px]">
      <UiText size="xs" weight="medium" color="foreground-muted" numberOfLines={1}>
        {props.label}
      </UiText>
      <If when={props.note}>
        {(note) => (
          <UiText size="xs" color="foreground-muted" numberOfLines={1} class="ml-auto" style={{ fontVariant: ["tabular-nums"] }}>
            {note()}
          </UiText>
        )}
      </If>
    </View>
  );
}

/** The gh footer: a 6 pt dot and GH_NOTE[gh], 12 pt muted. The same row says the last read failed (`stale`). */
function GhFooter(props: { note: string; testID?: string }): JSX.Element {
  return (
    <View class="flex-row items-center gap-[6px] px-[8px] pt-[6px] pb-[2px]" testID={props.testID ?? "work-gh-note"}>
      <View class="size-[6px] shrink-0 rounded-(--radius-round) bg-foreground-muted" />
      <UiText size="xs" color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
        {props.note}
      </UiText>
    </View>
  );
}

/** A nested link's parent title (the row trims the shared prefix). */
function parentTitleOf(link: WorkLink, links: readonly WorkLink[]): string {
  if (!link.parent) return "";
  return links.find((candidate) => candidate.ref === link.parent)?.title ?? "";
}

/** The card's body. */
function WorkBody(props: { hostId: string; sessionId: string; variant: WorkVariant; onNavigate?: () => void }): JSX.Element {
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
  const state = () => model().state();
  const repo = () => state()?.repo ?? null;
  const ghNote = () => model().ghNote();
  const hasNeeds = () => needs().length > 0;
  const hasLinks = () => links().length > 0;
  const hasRepo = () => repo() !== null;
  const surface = () => {
    if (props.variant === "tab" || props.variant === "sheet") return "grow";
    // The column sits on the page: no fill of its own, only the hairline. The popover floats over the transcript, so it
    // keeps the lowest surface that still separates it from the page, inside the same hairline, and no shadow.
    return cx("min-h-0 w-[240px] shrink rounded-(--radius-legacy-10) border border-border-over-page", props.variant === "popover" ? "bg-surface1" : "bg-surface0");
  };
  const padding = () => (props.variant === "tab" || props.variant === "sheet" ? "px-[10px] py-[6px]" : "p-[6px]");
  const jump = (need: Parameters<typeof jumpToNeed>[2]) => {
    leaves();
    jumpToNeed(props.hostId, props.sessionId, need);
  };
  const showLinkInChat = (link: WorkLink) => {
    leaves();
    if (link.messageID) {
      void jumpToMessage({
        hostId: props.hostId,
        sessionId: props.sessionId,
        messageID: link.messageID,
        ...(link.callID ? { callID: link.callID } : {}),
      });
    }
  };
  const openLinkUrl = (url: string) => {
    leaves();
    openRepositoryUrl(url);
  };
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
        <List
          viewport="parent"
          each={needs()}
          keyExtractor={(need) => need.key}
          estimatedItemSize={28}
          header={<SectionHeader label="Needs you" note={String(needs().length)} />}
          testID="work-needs-list"
        >
          {(need) => (
            <NeedRow
              need={need()}
              touch={touch()}
              onJump={() => jump(need())}
              onDismiss={() => void model().resolve(need())}
            />
          )}
        </List>
      </If>
      <If when={hasLinks()}>
        <List
          viewport="parent"
          each={links()}
          keyExtractor={(link) => link.ref}
          estimatedItemSize={28}
          header={<SectionHeader label="Links" />}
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
              onShowInChat={showLinkInChat}
              onOpenUrl={openLinkUrl}
            />
          )}
        </List>
      </If>
      <If when={hasRepo()}>
        <View class="flex-col" testID="work-repo-section">
          <SectionHeader label={repoHeading().title} note={repoHeading().note ?? ""} />
          <RepoRows
            repo={() => repo() as NonNullable<ReturnType<typeof repo>>}
            state={state}
            touch={touch}
            moreOpen={() => moreOpen()}
            onToggleMore={() => moreOpen.set(!moreOpen())}
            onOpenRepository={(checkout) => openCheckout(scope(), checkout)}
          />
        </View>
      </If>
      <If when={ghNote()}>{(note) => <GhFooter note={note()} />}</If>
      <If when={model().stale()}>
        <GhFooter note="Out of date, trying again" testID="work-stale-note" />
      </If>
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
    count: () => 0,
    hasContent: () => false,
    resolve: async () => {},
    refresh: async () => {},
    show: () => () => {},
    visible: () => false,
    observe: () => {},
  };
}

/** The Work card for a session in the given placement. Renders nothing when there is no content. */
export function WorkCard(props: WorkCardProps): JSX.Element {
  const core = useCore();
  const model = (): WorkModel => {
    const host = core.host(props.hostId);
    return host ? workModel(host, props.sessionId) : emptyWork();
  };
  return (
    <If when={model().hasContent() && workCardStateReady()}>
      <WorkBody hostId={props.hostId} sessionId={props.sessionId} variant={props.variant} onNavigate={props.onNavigate} />
    </If>
  );
}
