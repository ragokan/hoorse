// The Board's item page (mockup 05): the issue or pull request in the Board itself, with no trip to GitHub. The issue's text and
// comments through the shared Markdown renderer; the pull request's card, checks (failing first) and review; the sessions working
// on it with Open session and New session; and the Status picker, Open on GitHub and the item menu in the header.
//   Wide ("page"): the main column of the Board, a ScreenHeader with the back chevron and "Board › #691", the text in the chat's width
//   centred left of the cards' 380 pt column (the cards go under the title when the page is too narrow for both). Phone ("sheet"): sheet.tsx.
import { signal, View, type JSX } from "nsh";
import type { BoardItemDetail } from "@hoorse/protocol/board";
import { ScreenHeader } from "../../../app";
import { IconButton, Pressable, ScrollArea, UiText } from "../../../ui";
import { openRepositoryUrl } from "../../work/actions";
import { ItemActionsMenu } from "../actions/menu";
import { StatusPicker } from "../actions/status-picker";
import { Comments, Description, Headline, subtitleOf } from "./body";
import { ItemGate, StaleNote, type ReadyItem } from "./content";
import { ChecksCard, PullCard } from "./pull";
import { createItemSessions, SessionsCard } from "./sessions";
import { ItemSheet } from "./sheet";
import { useBoardItem, type ItemModel } from "./store";

/** The page keeps its cards beside the text from this width (the main column's own); under it they sit under the title. */
export const SIDE_BY_SIDE_MIN_WIDTH = 820;

/** The text column: the chat's own width (Settings › Appearance › Layout › Chat width, `content-max-width`), centred in the scroller. */
const TEXT_COLUMN = "w-full max-w-(--content-max-width) flex-col gap-[16px] self-center";

/** The first project the item is on that has a Status field: the picker's. */
function statusProject(item: BoardItemDetail) {
  return item.projects.find((project) => project.statusField !== null);
}

/** The cards of the item: its pull request, that pull request's checks and the sessions. */
function Cards(props: { item: () => BoardItemDetail; sessions: ReturnType<typeof createItemSessions> }): JSX.Element {
  return (
    <>
      <If when={props.item().pull}>
        {(pull) => (
          <>
            <PullCard pull={pull()} />
            <ChecksCard runs={pull().checkRuns} />
          </>
        )}
      </If>
      <SessionsCard model={props.sessions} />
    </>
  );
}

function PageContent(props: { hostId: string; ready: () => ReadyItem }): JSX.Element {
  const item = () => props.ready().item;
  const width = signal(0);
  const sideBySide = () => width() >= SIDE_BY_SIDE_MIN_WIDTH;
  const sessions = createItemSessions({ hostId: () => props.hostId, item });
  return (
    <View class="min-h-0 flex-1 flex-row" onLayout={(event) => width.set(Math.round(event.bounds.size.width))} testID="board-item-content">
      <ScrollArea class="min-w-0 flex-1" contentClass="flex-col px-[34px] py-[24px]" testID="board-item-main">
        <View class={TEXT_COLUMN} testID="board-item-column">
          <Headline item={item()} login={props.ready().login} />
          <If when={!sideBySide()}>
            <View class="flex-col gap-[12px]" testID="board-item-stacked">
              <Cards item={item} sessions={sessions} />
            </View>
          </If>
          <View class="flex-col gap-[14px]">
            <Description item={item()} />
            <Comments item={item()} />
            <StaleNote stale={props.ready().stale} />
          </View>
        </View>
      </ScrollArea>
      <If when={sideBySide()}>
        <ScrollArea class="w-[380px] shrink-0 border-l border-border" contentClass="flex-col gap-[12px] p-[16px]" testID="board-item-side">
          <Cards item={item} sessions={sessions} />
        </ScrollArea>
      </If>
    </View>
  );
}

/** The page's header: back, "Board › #691" over "owner/repo · Issue", the Status picker, Open on GitHub and the item menu. */
function PageHeader(props: { hostId: string; model: ItemModel; itemRef: string; onClose: () => void }): JSX.Element {
  const ready = () => (props.model.state().kind === "ready" ? (props.model.state() as { item: BoardItemDetail }).item : null);
  const number = () => props.itemRef.slice(props.itemRef.lastIndexOf("#"));
  return (
    <ScreenHeader
      testID="board-item-header"
      left={
        <>
          <IconButton icon="chevron-left" accessibilityLabel="Back to the Board" tooltip="Back" onPress={props.onClose} testID="board-item-back" />
          <View class="min-w-0 flex-1 flex-col">
            <View class="flex-row items-center gap-[6px]" testID="board-item-crumb">
              <Pressable focusRing="inside" accessibilityLabel="Board" onPress={props.onClose}>
                <UiText size="base" weight="bold" color="foreground-muted">
                  Board
                </UiText>
              </Pressable>
              <UiText size="base" weight="bold" color="foreground-muted">
                ›
              </UiText>
              <UiText size="base" weight="bold" numberOfLines={1} testID="board-item-crumb-number">
                {number()}
              </UiText>
            </View>
            <If when={ready()}>
              {(item) => (
                <UiText size="xs" color="foreground-muted" numberOfLines={1} testID="board-item-subtitle">
                  {subtitleOf(item())}
                </UiText>
              )}
            </If>
          </View>
        </>
      }
      right={
        <If when={ready()}>
          {(item) => (
            <>
              <If when={statusProject(item())}>
                {(project) => (
                  <View testID="board-item-status">
                    <StatusPicker hostId={props.hostId} itemRef={item().ref} project={project()} />
                  </View>
                )}
              </If>
              <IconButton icon="external-link" accessibilityLabel="Open on GitHub" tooltip="Open on GitHub" onPress={() => openRepositoryUrl(item().url)} testID="board-item-github" />
              <ItemActionsMenu hostId={props.hostId} item={item()} mode="press">
                <IconButton icon="dots" accessibilityLabel="More actions" tooltip="More" hasPopup testID="board-item-more" />
              </ItemActionsMenu>
            </>
          )}
        </If>
      }
    />
  );
}

/** The item page of `itemRef`, read through `hostId`. `onClose` is the back chevron (page) or the sheet's close. */
export function BoardItemPage(props: { hostId: string; itemRef: string; presentation: "page" | "sheet"; onClose: () => void }): JSX.Element {
  const model = useBoardItem({ hostId: () => props.hostId, itemRef: () => props.itemRef });
  return (
    <If
      when={props.presentation === "sheet"}
      else={
        <View class="flex-1 bg-surface0" testID="board-item-page">
          <PageHeader hostId={props.hostId} model={model} itemRef={props.itemRef} onClose={props.onClose} />
          <ItemGate hostId={props.hostId} model={model}>
            {(ready) => (
              <Each of={[ready().item.ref]} key={(ref) => ref}>
                {() => <PageContent hostId={props.hostId} ready={ready} />}
              </Each>
            )}
          </ItemGate>
        </View>
      }
    >
      <ItemSheet hostId={props.hostId} itemRef={props.itemRef} model={model} onClose={props.onClose} />
    </If>
  );
}
