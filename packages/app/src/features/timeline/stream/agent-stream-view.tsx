// `AgentStreamView`: the dispatch of `renderStreamItemContent`, `renderStreamItemWithTurnFooter`,
// `StreamItemWrapper`, the empty state and `ScrollToBottomButton`, the turn footer and the frame
// (16 pt content padding, the 32 pt older-history slot with its spinner).
//
// The rows go in NSH's `List`: `alignment="bottom"` keeps the reading order, opens at the newest row and
// follows the end while a reply streams; `onLoadMoreAtStart` loads the next older page. Cells are recycled, so a
// cell renders its row again only when it is handed another item (`Each` keyed by kind and id);
// the row reads its item in bindings, and per-item state lives in the timeline view state.
//
// Related pieces: the queued-prompt filter, Find in chat (chat-find/), the chat
// outline and the prompt jump picker (chat-outline/), tool image mosaics
// (`renderToolImages`) and the image lightbox.
import { cleanup, computed, effect, type JSX, keymap, lifecycle, List, type ListRef, reduceMotion, signal, untracked, View } from "nsh";
import { appLifecycle, chatColumnSidePadding, isAndroid, isCompact, isDesktop, isIOS, isNative, PHONE_TRANSCRIPT_TEXT_INSET, usePageShown, usePaneFocus } from "../../../app";
import { createChatStream, sameElements, type SessionTimeline } from "../../../core/index";
import { frontChange } from "../../../core/model/prepend";
import { appearanceSettings, chatWidthMax } from "../../../ui/appearance";
import { CHROMIUM_WHEEL_LINE, SCROLLBAR_THEME } from "../../../ui/controls/layout";
import { rowIconHitSlop } from "../../../ui/controls/hit-slop";
import { cx } from "../../../ui/controls/shared";
import { Spinner } from "../../../ui/controls/spinner";
import { revealTextRange } from "../../../ui/controls/text-range";
import { Icon } from "../../../ui/icons/Icon";
import { UiText } from "../../../ui/text";
import { genuiBuild } from "../logic/genui-registry";
import { describeToolCall, type GroupableItem } from "../logic/grouping";
import { createStreamLayout, type StreamLayoutItem, type TurnFooterHost } from "../logic/layout";
import type { ReadingRowReplacements } from "../logic/reading-anchor";
import { isQuestionCard } from "../logic/question-model";
import { createStreamPresentation, type StreamPresentation } from "../logic/stream-presentation";
import { WEB_STREAM_STRATEGY } from "../logic/stream-strategy";
import { isAgentMessageRow, type StreamItem, type ToolCallItem } from "../logic/stream-types";
import { createStreamTurnTiming } from "../logic/turn-time";
import { Pressable } from "../../../ui/controls/pressable";
import { TimelineContext, type DisclosureHoldRequest, type TimelineEnvironment, useTimeline } from "../view-state";
import { resolveAssistantTurnForkBoundary } from "../logic/turn-boundary";
import type { AssistantForkMode } from "../rows/assistant-fork-menu";
import { collectToolImages } from "../logic/result-images";
import { ChatFindModel } from "../find/chat-find-model";
import { ChatFindWidget } from "../find/chat-find-widget";
import {
  createScrollKeyboardDismiss,
  ScrollKeyboardDismissContext,
  scrollKeyboardDismissMode,
} from "./scroll-keyboard-dismiss/use-scroll-keyboard-dismiss";
import { matchRanges } from "../find/matches";
import {
  abandonHistoryStartPaginationRequest,
  createHistoryStartPaginationState,
  evaluateHistoryStartPagination,
  historyStartDistance,
  rearmHistoryStartPagination,
  settleHistoryStartPagination,
  type HistoryStartPaginationInput,
  type HistoryStartPaginationTransition,
} from "./history-start-pagination";
import { countMarkdownMatches } from "../markdown/markdown";
import {
  cancelSendFollow,
  followSentRow,
  lastRowKey,
  nearBottomWrite,
  NOT_FOLLOWING_SEND,
  READING_LINE_FRACTION,
  readingMessageIDAtLine,
  readingMessageIDAtOrBefore,
  readingMessageIDFromViewable,
  type ReadingLineRowLike,
  sendFollowReachedEnd,
  sendScrollToEnd,
  type ViewableIndexLike,
} from "./scroll-reading";
import {
  flushReadingPositions,
  readingPositionsLoaded,
  recallReadingPosition,
  type ReadingPosition,
  registerReadingSource,
  rememberReadingPosition,
  readingPositionKey,
  whenReadingPositionsLoaded,
} from "./reading-memory";
import {
  CHAT_OUTLINE_MIN_PANEL_WIDTH,
  chatColumnRailGutters,
  resolveActivePromptID,
} from "../outline/model";
import { HistoryChangedError, readPromptIndex, visiblePromptIndex, type KeptPromptIndex } from "../outline/prompt-index";
import { ChatOutlineRail } from "../outline/rail";
import { PromptJumpPicker } from "../outline/jump-picker";
import { TimelineLightbox } from "../rows/lightbox";
import { ToolImages } from "../rows/tool-images";
import { AgentMessageRow, GroupCalls, INLINE_GROUP_VIRTUALIZE_CALLS, InlineGroupList, OverviewToolCallGroupView } from "../rows/groups";
import {
  AssistantMessage,
  AssistantTurnFooter,
  CompactionMarker,
  Notification,
  RunningTurnFooter,
  TodoListCard,
  TURN_FOOTER_BOTTOM_SPACING,
  UserMessage,
} from "../rows/messages";
import { QuestionAnswerCard } from "../rows/question-answer";
import { GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT, ThoughtRow, ToolCall, type ToolCallProps } from "../rows/tool-call";
import { ToolCallSheet } from "../rows/tool-call-sheet";
import { isNeedsUserItem, NeedsUserRow, needsUserOfItem } from "../rows/needs-user";
import { isJumpMessage, isJumpToolCall, registerStreamEnd, registerStreamJumper } from "../jump";
import { TimelineSyncErrorCallout } from "./sync-error-callout";
import { createTurnStats, type TurnStatsSource } from "../logic/turn-stats";
import { COMPOSER_PILL_CLEARANCE } from "../../composer/logic/geometry";
import { TurnStatsButton } from "../rows/turn-stats";

/** The chat column: as wide as the window up to the content width setting, centered. */
const COLUMN = "w-full max-w-(--content-max-width) self-center";
/** The scroll-to-bottom button keeps at least this far from the list's bottom (`resolveBottomOverlayControlOffset`). */
const SCROLL_TO_BOTTOM_OFFSET = 16;
/** Its disc: 40 with 2 pt of hit slop on compact phones, 44 on wide touch screens and 32 with a pointer. */
const jumpButtonSize = () => (isCompact() ? 40 : isNative ? 44 : 32);
const jumpButtonClass = () => (isCompact() ? "size-[40px]" : isNative ? "size-11" : "size-8");
const jumpButtonGlyph = () => (isNative ? (isCompact() ? 18 : 20) : 16);
/** Pending cards that end the transcript keep the track pills' clearance above the composer or its pills, like the composer's dock slot. */
const DOCK_GAP = COMPOSER_PILL_CLEARANCE;

/** `resolveBottomOverlayTailInset`: what the tail still needs past the spacing it already has. */
export function bottomOverlayTailInset(requiredTailClearance: number, existingTailSpacing: number): number {
  return Math.max(0, requiredTailClearance - existingTailSpacing);
}

/** What the rows of one stream view share. */
interface StreamModel {
  env: TimelineEnvironment;
  presentation: () => StreamPresentation;
  stats: TurnStatsSource;
  /** The row a jump landed on (tinted surface2 until its timer clears it, or null). */
  jumpTint: () => string | null;
  /** A row's measured height changed (the rail's reading line walks measured heights only). */
  onRowLayout?: (id: string, height: number) => void;
}

/** How long a jumped-to row stays tinted surface2 before its background clears. */
export const JUMP_TINT_MS = 1200;

// ---------------------------------------------------------------------------------------------
// Tool calls

function SingleToolCall(props: { item: () => ToolCallItem; maxDetailHeight?: number; standalone?: boolean; model: StreamModel }) {
  const question = untracked(() => isQuestionCard(props.item()));
  if (question) {
    return <QuestionAnswerCard detail={(props.item().payload.data as { detail: Parameters<typeof QuestionAnswerCard>[0]["detail"] }).detail} />;
  }
  // Only a needs_user call can become the Attention block (section 9.6). Every other call returns the generic row
  // directly: a wrapping <If> re-evaluates on every streamed chunk (the row's item is handed over as a new object)
  // and remounts the row, and an opened tool group's calls with it.
  if (!untracked(() => isNeedsUserItem(props.item()))) {
    return <GenericToolCall item={props.item} maxDetailHeight={props.maxDetailHeight} standalone={props.standalone} model={props.model} />;
  }
  // A call still streaming its JSON has no title yet and keeps its generic row until then. Reactive, so the row
  // switches when the input completes.
  const needs = computed(() => needsUserOfItem(props.item()));
  return (
    <If
      when={needs()}
      else={<GenericToolCall item={props.item} maxDetailHeight={props.maxDetailHeight} standalone={props.standalone} model={props.model} />}
    >
      {(block) => {
        // The buttons and the resolved line need the item's id, which the call's result carries once it finished.
        const attention = props.model.env.attention;
        const id = () => block().id;
        return (
          <NeedsUserRow
            title={block().title}
            detail={block().detail}
            tinted={() => props.model.jumpTint() === props.item().id}
            status={() => {
              const needID = id();
              return attention && needID ? attention.status(needID) : undefined;
            }}
            onResolve={() => {
              const needID = id();
              if (attention && needID) void attention.resolve(needID, block().title);
            }}
            onAnswer={async (text) => {
              const needID = id();
              if (attention && needID) await attention.answer(needID, block().title, text);
            }}
          />
        );
      }}
    </If>
  );
}

/** A tool call's generic row: an agent call's `ToolCall`, or an orchestrator call's. */
function GenericToolCall(props: { item: () => ToolCallItem; maxDetailHeight?: number; standalone?: boolean; model: StreamModel }) {
  const source = untracked(() => props.item().payload.source);
  if (source === "agent") {
    const data = () => (props.item().payload as Extract<ToolCallItem["payload"], { source: "agent" }>).data;
    return (
      <ToolCall
        itemId={props.item().id}
        messageId={props.item().messageId}
        toolName={data().name}
        error={data().error}
        status={data().status}
        detail={data().detail}
        cwd={props.model.env.cwd()}
        metadata={data().metadata}
        images={props.item().images}
        agentMessage={data().agentMessage}
        standalone={props.standalone}
        maxDetailHeight={props.maxDetailHeight}
      />
    );
  }
  const data = () => (props.item().payload as Extract<ToolCallItem["payload"], { source: "orchestrator" }>).data;
  return (
    <ToolCall
      itemId={props.item().id}
      toolName={data().toolName}
      args={data().arguments}
      result={data().result}
      status={data().status}
      standalone={props.standalone}
      maxDetailHeight={props.maxDetailHeight}
    />
  );
}

/** The tool call sheet's call for a stream item: a tool call or a reasoning block. */
function sheetCallOf(item: StreamItem | undefined, cwd: string | undefined): ToolCallProps | null {
  if (item?.kind === "thought") {
    return { itemId: item.id, toolName: "thinking", args: item.text, status: item.status === "ready" ? "completed" : "executing" };
  }
  if (item?.kind !== "tool_call" || isQuestionCard(item) || needsUserOfItem(item)) return null;
  if (item.payload.source === "agent") {
    const data = item.payload.data;
    return {
      itemId: item.id,
      toolName: data.name,
      error: data.error,
      status: data.status,
      detail: data.detail,
      cwd,
      metadata: data.metadata,
      agentMessage: data.agentMessage,
    };
  }
  const data = item.payload.data;
  return { itemId: item.id, toolName: data.toolName, args: data.arguments, result: data.result, status: data.status };
}

/** A call in an opened group. A list recycles its cells, so a call is keyed by its kind and id: a cell gets a new row when handed another kind. */
function GroupMember(props: { call: () => GroupableItem; model: StreamModel }) {
  const key = computed(() => `${props.call().kind}:${props.call().id}`);
  return (
    <Each of={[key()]} key={(value) => value}>
      {() => <GroupMemberRow call={props.call} model={props.model} />}
    </Each>
  );
}

/** A call inside an opened group: closed rows, details at most 200 tall. */
function GroupMemberRow(props: { call: () => GroupableItem; model: StreamModel }) {
  const kind = untracked(() => props.call().kind);
  if (kind === "thought") {
    const thought = () => props.call() as Extract<StreamItem, { kind: "thought" }>;
    return (
      <ThoughtRow
        itemId={thought().id}
        text={thought().text}
        status={thought().status}
        maxDetailHeight={GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT}
        standalone={false}
      />
    );
  }
  if (kind === "user_message") {
    const row = () => props.call() as Extract<GroupableItem, { kind: "user_message" }>;
    return (
      <AgentMessageRow
        id={row().id}
        event={row().agentEvent}
        sender={row().sender}
        text={row().text}
        group={row().finishGroup}
        note={row().agentNote}
        timestamp={row().timestamp}
        nested
      />
    );
  }
  return (
    <SingleToolCall item={() => props.call() as ToolCallItem} maxDetailHeight={GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT} standalone={false} model={props.model} />
  );
}

/** A tool call or thought row, or the group it hosts. */
function ToolCallSlot(props: {
  item: () => Extract<StreamItem, { kind: "tool_call" | "thought" }>;
  model: StreamModel;
}) {
  const id = untracked(() => props.item().id);
  const group = () => props.model.presentation().groupsByHostId.get(id);
  const env = props.model.env;
  const groupExpanded = () => env.view.expandedGroups().has(id);
  const groupCalls = () => (group()?.run.calls ?? []).filter((call) => call.kind !== "thought" || call.text.trim());
  const calls = computed(() => (groupExpanded() ? groupCalls() : []));
  // Whether the details use the virtualized list is decided when the group opens and kept until it closes,
  // so a group opened below the threshold streams as a plain scroll view (no remount at 40) and the next
  // open uses the list if it has grown.
  const virtualInline = computed(() => env.view.isGroupVirtual(id));
  const single = () =>
    untracked(() => props.item().kind) === "thought" ? (
      <ThoughtRow
        itemId={id}
        text={(props.item() as Extract<StreamItem, { kind: "thought" }>).text}
        status={(props.item() as Extract<StreamItem, { kind: "thought" }>).status}
      />
    ) : (
      <>
        <SingleToolCall item={() => props.item() as ToolCallItem} model={props.model} />
        {/* Trustme's GenUI rows draw their own pictures (show_image); every other call keeps the strip. */}
        {untracked(() => genuiBuild()?.isTool(describeToolCall(props.item() as ToolCallItem).name)) ? null : (
          <ToolImages images={(props.item() as ToolCallItem).images} />
        )}
      </>
    );
  return (
    // The narrowed accessor keeps the last group while this branch is disposed: a dispose that
    // clears the timeline's state re-runs the child's getters before the branch is unmounted.
    <If when={group()} else={single()}>
      {(shownGroup) => (
        <OverviewToolCallGroupView
          group={shownGroup()}
          expanded={groupExpanded()}
          onExpandedChange={(groupId, expanded) =>
            env.view.setGroupExpanded(groupId, expanded, expanded && groupCalls().length >= INLINE_GROUP_VIRTUALIZE_CALLS)
          }
          afterHeader={<ToolImages images={collectToolImages(group()?.run.calls ?? [])} />}
          inlineList={() =>
            virtualInline() ? (
              <InlineGroupList calls={calls()} latestCallId={group()?.run.latest.id ?? ""}>
                {(call) => <GroupMember call={call} model={props.model} />}
              </InlineGroupList>
            ) : null
          }
        >
          {() =>
            isCompact() ? (
              <GroupCalls calls={calls()}>{(call) => <GroupMember call={call} model={props.model} />}</GroupCalls>
            ) : (
              <Each of={calls()} key={(call) => call.id}>
                {(call) => <GroupMember call={call} model={props.model} />}
              </Each>
            )
          }
        </OverviewToolCallGroupView>
      )}
    </If>
  );
}

// ---------------------------------------------------------------------------------------------
// Rows

/** `renderStreamItemContent`: one stream item's row, by kind. */
function StreamRowContent(props: { layout: () => StreamLayoutItem; model: StreamModel }) {
  const item = () => props.layout().item;
  const kind = untracked(() => item().kind);
  const id = untracked(() => item().id);
  switch (kind) {
    case "user_message": {
      const user = () => item() as Extract<StreamItem, { kind: "user_message" }>;
      const group = computed(() => props.model.presentation().groupsByHostId.has(id));
      const agentRow = untracked(() => isAgentMessageRow(user()));
      return (
        <>
          <If
            when={group()}
            else={
              agentRow ? (
                <AgentMessageRow
                  id={id}
                  event={user().agentEvent!}
                  sender={user().sender!}
                  text={user().text}
                  group={user().finishGroup}
                  note={user().agentNote}
                  timestamp={user().timestamp}
                />
              ) : (
                <UserMessage
                  itemId={id}
                  messageId={user().messageId}
                  message={user().text}
                  automationLabel={user().automationLabel}
                  images={user().images}
                  attachments={user().attachments}
                  metadata={user().metadata}
                  timestamp={user().timestamp.getTime()}
                />
              )
            }
          >
            <ToolCallSlot item={() => item() as never} model={props.model} />
          </If>
        </>
      );
    }
    case "peer_message": {
      const peer = () => item() as Extract<StreamItem, { kind: "peer_message" }>;
      return <AgentMessageRow id={id} event="peer-message" sender={peer().sender} text={peer().text} timestamp={peer().timestamp} />;
    }
    case "assistant_message":
      return (
        <AssistantMessage
          itemId={id}
          message={(item() as Extract<StreamItem, { kind: "assistant_message" }>).text}
          phase={props.layout().phase}
        />
      );
    case "thought":
    case "tool_call":
      return (
        <>
          <ToolCallSlot
            item={() => item() as Extract<StreamItem, { kind: "tool_call" | "thought" }>}
            model={props.model}
          />
        </>
      );
    case "notification": {
      const note = () => item() as Extract<StreamItem, { kind: "notification" }>;
      return <Notification level={note().level} message={note().message} />;
    }
    case "todo_list": {
      const todo = () => item() as Extract<StreamItem, { kind: "todo_list" }>;
      return <TodoListCard itemId={id} items={todo().items} activity={todo().activity} />;
    }
    case "compaction": {
      const marker = () => item() as Extract<StreamItem, { kind: "compaction" }>;
      return <CompactionMarker status={marker().status} trigger={marker().trigger} preTokens={marker().preTokens} />;
    }
    default:
      return null;
  }
}

/** `StreamItemWrapper`: the column and the gap below it. */
function StreamItemWrapper(props: { layout: () => StreamLayoutItem; children: JSX.Element }) {
  return (
    <View class={COLUMN} style={{ marginBottom: props.layout().gapBelow }}>
      <View>{props.children}</View>
    </View>
  );
}

/** A completed turn's footer row (`CompletedTurnFooterRow`): 6 below the turn, the column's width. */
function CompletedTurnFooterRow(props: { host: () => TurnFooterHost; model: StreamModel }) {
  const env = useTimeline();
  const start = () => props.host().items[props.host().startIndex];
  // `handleFork`: through the reply the footer sits under, when it has an id of its own.
  const fork = () => {
    const boundary = resolveAssistantTurnForkBoundary(start());
    const handler = env.forkTurn?.();
    return boundary && handler ? (mode: AssistantForkMode) => handler(boundary.boundaryMessageId, mode) : undefined;
  };
  const getContent = () => WEB_STREAM_STRATEGY.collectAssistantResponseContent(props.host().items, props.host().startIndex);
  const messageId = () => start()?.messageId;
  // The stats follow every message of the chat: a streamed delta elsewhere leaves these values, and the footer, as they are.
  const durationMs = computed(() => (messageId() ? props.model.stats.durationMs(messageId()!) : undefined));
  const hasStats = computed(() => !!messageId() && props.model.stats.has(messageId()!));
  return (
    <View class={cx(COLUMN, "mt-1.5")} testID="turn-footer-row">
      <AssistantTurnFooter
        getContent={start()?.kind === "assistant_message" ? getContent : undefined}
        completedAt={props.host().timing?.completedAt}
        durationMs={durationMs()}
        stats={hasStats() ? (hitSlop) => <TurnStatsButton stats={props.model.stats} messageId={messageId()!} hitSlop={hitSlop} /> : undefined}
        onFork={fork()}
        isForkPending={env.actionPending?.() ?? false}
      />
    </View>
  );
}

/** One cell's row: its content in the wrapper, with the turn footer it ends (if any). */
function StreamRow(props: { layout: () => StreamLayoutItem; model: StreamModel }) {
  const footer = () => props.layout().completedFooter;
  const footerFirst = () => props.layout().frameOrder === "footer-then-content";
  return (
    <View
      testID="stream-row"
      onLayout={(event) => {
        const height = event.bounds.size.height;
        if (height > 0) props.model.onRowLayout?.(props.layout().item.id, height);
      }}
    >
      <If when={footer() && footerFirst()}>
        <CompletedTurnFooterRow host={() => footer()!} model={props.model} />
      </If>
      <StreamItemWrapper layout={props.layout}>
        <StreamRowContent layout={props.layout} model={props.model} />
      </StreamItemWrapper>
      <If when={footer() && !footerFirst()}>
        <CompletedTurnFooterRow host={() => footer()!} model={props.model} />
      </If>
    </View>
  );
}

/**
 * A recycled cell: renders its row again only when handed another item. A group's host takes the kind of its latest
 * call (grouping.ts `createHost`), and a reasoning part and a tool call render through the same `ToolCallSlot`: they
 * share a key, so a turn that alternates them keeps its row, and the sheet that row opened, instead of rebuilding both.
 */
function StreamCell(props: { layout: () => StreamLayoutItem; model: StreamModel }) {
  const key = computed(() => {
    const { kind, id } = props.layout().item;
    return `${kind === "thought" ? "tool_call" : kind}:${id}`;
  });
  return (
    <Each of={[key()]} key={(value) => value}>
      {() => <StreamRow layout={props.layout} model={props.model} />}
    </Each>
  );
}

// ---------------------------------------------------------------------------------------------
// The view

/** What a screen can do to the stream from outside (the AgentStreamView ref). */
export interface AgentStreamController {
  /** Follows the stream to its end (a prompt went out: submitPrompt's scrollToBottom). */
  scrollToEnd(animated?: boolean): void;
  /** Opens "Jump to earlier prompt" (the `session.prompt-jump` action). */
  openPromptJump(): void;
  /**
   * Scrolls to a message's first row, or to its tool call's row when `callID` is given (loading older
   * pages until it is loaded), then tints the row surface2 for 1.2 s. False when the row cannot be found.
   */
  jumpToMessage(messageID: string, callID?: string): Promise<boolean>;
}

export interface AgentStreamViewProps {
  env: TimelineEnvironment;
  testID?: string;
  /** Receives the stream's controller once it mounts. */
  controller?: (controller: AgentStreamController) => void;
  /**
   * What an overlay over the stream's bottom edge (the composer's tracks bar) needs kept free under the
   * last row (`bottomOverlayTailClearance`; 0: none).
   */
  bottomOverlayTailClearance?: number;
  /** Where the bottom controls (Scroll to bottom) sit above the list's bottom: at least 16 and this, and over any pending cards that end the transcript. */
  bottomOverlayControlClearance?: number;
  /**
   * The overlay's own height over the list's bottom (the tracks bar: its pills and their gap; 0: none). Pending cards that
   * end the transcript sit the mockup's dock gap above it, where the last row keeps the whole tail clearance.
   */
  bottomOverlayRailHeight?: number;
  /**
   * The chat column's gutters while the outline rail shows, else null. The session's composer lane follows
   * them.
   */
  onColumnInsetsChange?: (insets: { left: number; right: number } | null) => void;
  /**
   * iOS and Android: the height of the header floating over the stream's top edge. The rows start under it and
   * scroll beneath it.
   */
  topOverlayInset?: number;
  /** How far the keyboard lifts the whole stream (its layout offset, `top: -keyboardLift`); the empty state follows it. */
  keyboardLift?: number;
  /**
   * The session's pending permission and question cards at the transcript's end, after the turn footer.
   * `shown` false renders nothing.
   */
  pendingRequests?: { shown: () => boolean; render: () => JSX.Element };
  /**
   * The stream footer's own tail content after the pending cards (the managed Side chat's last-answer actions).
   * `shown` false is the null.
   */
  footer?: { shown: () => boolean; render: () => JSX.Element };
}

/** `PROMPT_JUMP_TOP_INSET_PX`: a jumped-to prompt lands this far below the viewport's top. */
const PROMPT_JUMP_TOP_INSET = 8;
const READING_RESTORE_MS = 1500;
/** How often a scrolling reader's place is committed. */
const READING_CAPTURE_MS = 250;
const READING_RESTORE_PAGES = 8;

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** How often Find's query occurs in an item as it renders (user prompts and replies; `searchableBlocks`). */
function itemMatchCount(item: StreamItem, query: string): number {
  if (item.kind === "user_message" && !item.agentEvent) return matchRanges(item.text, query).length;
  if (item.kind === "assistant_message") return countMarkdownMatches(item.text, query);
  return 0;
}

// Each open timeline's prompt index and the latest prompt it was read at: a chat shown again (resident or lingering)
// takes it instead of reading every prompt again. The history epoch counts within one timeline, so it goes with it.
const keptPromptIndexes = new WeakMap<SessionTimeline, { index: KeptPromptIndex; latest: string | null }>();

/**
 * How far the viewport's bottom is from the transcript's end, read the same past two viewports: Scroll to bottom's lift only
 * uses it while the cards docked at the end are in reach, and docked cards fit the viewport.
 */
function transcriptEndDistance(contentHeight: number, viewportHeight: number, offsetY: number): number {
  return Math.min(Math.max(0, contentHeight - viewportHeight - offsetY), 2 * viewportHeight + 1);
}

/** The session's timeline: messages, tool calls and turn footers, newest at the bottom. */
export function AgentStreamView(props: AgentStreamViewProps) {
  const env = props.env;
  const timeline = env.timeline;

  // The session's chat stream (core's `createChatStream` over the messages), without the prompts queued for
  // delivery: the composer's queue shows those.
  // While its window is in the background (NSH `lifecycle`: minimized, hidden, a phone app away) or its page doesn't
  // show (a session screen kept hidden, one under Settings) the view keeps the stream it shows and the timeline runs on
  // alone; it catches up as it shows again.
  const pageShown = usePageShown();
  const snapshot = computed((shown?: ReturnType<typeof timeline.stream>) =>
    shown && (lifecycle() === "background" || !pageShown()) ? shown : timeline.stream(),
  );

  // The history epoch: a message leaving the timeline (a revert, a compaction rewrite)
  // invalidates what Find and the prompt index read.
  const epoch = () => timeline.historyEpoch();

  const running = computed(() => snapshot().running);
  const present = createStreamPresentation();
  const presentation = computed(() =>
    present({
      tail: snapshot().items,
      head: snapshot().head,
      isTurnActive: running(),
    }),
  );
  const deriveTiming = createStreamTurnTiming();
  const layoutStream = createStreamLayout();
  const timing = computed(() => deriveTiming({ isTurnActive: running(), tail: presentation().tail, head: presentation().head }).byItemId);
  const layout = computed(() =>
    layoutStream({
      strategy: WEB_STREAM_STRATEGY,
      isTurnActive: running(),
      history: presentation().tail,
      liveHead: presentation().head,
      timingByItemId: timing(),
    }),
  );
  // The List's rows, as an array: the List matches the rows of an array by key (`keyExtractor` below), so rows that were
  // rebuilt keep their cells and measurements, and the row the reader is on keeps its place when rows come in above it.
  let shown: { history: readonly StreamLayoutItem[]; head: readonly StreamLayoutItem[]; rows: readonly StreamLayoutItem[] } | undefined;
  const rows = computed((): readonly StreamLayoutItem[] => {
    const history = layout().history;
    const head = layout().liveHead;
    if (shown && shown.history === history && sameElements(shown.head, head)) return shown.rows;
    const next = head.length === 0 ? history : [...history, ...head];
    if (shown && shown.rows[0]?.item.id !== next[0]?.item.id) {
      // A page of older history changes the first rows of the history only; the rows after them are the ones the reader had.
      const front = frontChange(shown.history, history);
      keepRunKeys(
        front ? [...shown.rows.slice(0, front.previousFront), ...shown.rows.slice(shown.history.length)] : shown.rows,
        presentation().readingRowReplacements,
      );
    }
    shown = { history, head, rows: next };
    return next;
  });
  // The row of a run of calls takes the id of its first call. An older page that extends the run at the start of the loaded
  // history gives it an older first call, so the row at the start would be a new row to the List (and the reader's row
  // gone). It keeps the key it had instead: the replaced id is the run's row now (`readingRowReplacements`).
  const runKeys = new Map<string, string>();
  const rowKey = (row: StreamLayoutItem) => runKeys.get(row.item.id) ?? row.item.id;
  function keepRunKeys(before: readonly StreamLayoutItem[], replacements: ReadingRowReplacements) {
    for (const row of before) {
      const run = replacements.get(row.item.id);
      if (run) runKeys.set(run, rowKey(row));
    }
  }
  const rowIndex = (match: (row: StreamLayoutItem) => boolean): number => {
    const source = rows();
    for (let index = 0; index < source.length; index++) {
      if (match(source.at(index)!)) return index;
    }
    return -1;
  };
  const findRow = (match: (row: StreamLayoutItem) => boolean): StreamLayoutItem | undefined => {
    const source = rows();
    for (let index = 0; index < source.length; index++) {
      const row = source.at(index)!;
      if (match(row)) return row;
    }
    return undefined;
  };
  // A jump landing: the row id tinted surface2 for JUMP_TINT_MS (cleared early by the next jump or unmount).
  const jumpTint = signal<string | null>(null);
  let jumpTintTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => {
    clearTimeout(jumpTintTimer);
    jumpTintTimer = undefined;
  });
  const model: StreamModel = { env, presentation, stats: createTurnStats(timeline), jumpTint };

  let list: ListRef | undefined;
  const nearBottom = signal(true);
  // A prompt went out and the transcript follows it to its very end (`lastRow`).
  let sendFollow = NOT_FOLLOWING_SEND;
  const paneWidth = signal(0);
  const ready = () => timeline.state() === "ready";
  const restoreKey = readingPositionKey(env.host.id, timeline.sessionID);
  // The stored places are read when the app starts: a chat that mounts before that waits for them (below).
  const restoreTarget = signal(recallReadingPosition(restoreKey));
  // The timeline keeps the range from the reading place down while no screen shows it (SessionTimeline.trim).
  const remember = (position: ReadingPosition | null) => {
    rememberReadingPosition(restoreKey, position);
    timeline.keepReadingFrom(position?.message ?? null);
  };
  timeline.keepReadingFrom(restoreTarget()?.message ?? null);
  const restoring = signal(restoreTarget() !== null || !readingPositionsLoaded());
  const requestsShown = () => props.pendingRequests?.shown() ?? false;
  const footerShown = () => props.footer?.shown() ?? false;
  // Empty only when there is nothing at the tail either (no turn footer, no pending card).
  const empty = () => ready() && rows().length === 0 && !running() && !layout().auxiliaryTurnFooter && !requestsShown();
  // The empty state is centred in the stream, which the keyboard lifts (`keyboardLift`). It follows the lift, but never
  // above the header's inset: rendered, its top is min(lift, topOverlayInset). Keyboard down, that is 0, as it was.
  const emptyStateTop = () => {
    const lift = props.keyboardLift ?? 0;
    return lift + Math.min(lift, props.topOverlayInset ?? 0);
  };
  // History-start pagination (history-start-pagination.ts): a chat whose
  // rows stop short of the viewport cannot be scrolled to its start, so an underfilled chat loads
  // older pages on its own, in bounded fills, until the viewport fills; scrolling to the start
  // (onLoadMoreAtStart) rearms it. A page that fails or makes no progress latches the fill off;
  // the callout's Retry reads it again directly.
  const pagination = signal(createHistoryStartPaginationState());
  // offsetY: the distance from the history's start (historyStartDistance); endDistance: from the transcript's end
  // (transcriptEndDistance). Both read the same far from their end, so a scroll there writes nothing.
  // `offsetKey`: the progress key the offset was read at. A page that lands prepends rows above the viewport and the list
  // keeps the reader's place by moving the offset, which no scroll event reports until the next frame; until one does,
  // the offset is the one from before the page and says nothing about where the reader is now.
  const metrics = signal({ offsetY: 0, offsetKey: "", viewportHeight: 0, endDistance: 0 });
  // A resize of the list's viewport (the keyboard, the composer lane leaving fullscreen) can leave
  // the offset where it was while the viewport regrows: the tail, and a docked pending card with it,
  // sinks below the lane. While the reader was at the tail, re-pin to the end after the resize.
  let repinQueued = false;
  const repinToTail = () => {
    if (repinQueued || untracked(restoring)) return;
    repinQueued = true;
    requestAnimationFrame(() => {
      repinQueued = false;
      if (!untracked(restoring)) list?.scrollToEnd({ animated: false });
    });
  };
  const viewableCount = signal(0);
  const progressKey = computed(() => `${timeline.historyEpoch()}:${timeline.messageIDs().length}`);
  const paginationInput = computed((): HistoryStartPaginationInput => {
    const m = metrics();
    // The List reports no content height until it scrolls, and a short chat never scrolls: the
    // rows are underfilled exactly when every loaded row is viewable at once.
    return {
      // An offset from before the last page landed counts as away from the start: reading it as the start loaded a
      // page after every page (the whole history at once from a host that answers at once), however far the list had moved.
      distanceFromHistoryStart: historyStartDistance(m.offsetKey === progressKey() ? m.offsetY : Infinity),
      hasOlderHistory: timeline.hasOlder(),
      isLoadingOlderHistory: timeline.loadingOlder(),
      isReady: ready() && !restoring() && m.viewportHeight > 0,
      isUnderfilled: ready() && m.viewportHeight > 0 && viewableCount() >= rows().length,
      progressKey: progressKey(),
    };
  });
  const applyPaginationTransition = (transition: HistoryStartPaginationTransition) => {
    if (transition.state !== pagination()) pagination.set(transition.state);
    if (!transition.shouldLoad) return;
    const requestedProgressKey = progressKey();
    const startedBefore = timeline.loadingOlder();
    void timeline.loadOlder();
    if (!startedBefore && !timeline.loadingOlder())
      pagination.set(abandonHistoryStartPaginationRequest(pagination(), requestedProgressKey));
  };
  effect(() => {
    const input = paginationInput();
    const state = pagination();
    if (state.status === "settling" && !input.isLoadingOlderHistory) {
      applyPaginationTransition(settleHistoryStartPagination(state, input));
      return;
    }
    applyPaginationTransition(evaluateHistoryStartPagination(state, input));
  });
  const loadOlder = () => {
    if (untracked(restoring)) return;
    const rearmed = rearmHistoryStartPagination(pagination());
    if (rearmed !== pagination()) pagination.set(rearmed);
    else applyPaginationTransition(evaluateHistoryStartPagination(pagination(), paginationInput()));
  };

  /** Waits for the initial history page: a search typed before it lands waits with it instead of
   * settling on the still-empty loaded set. */
  const waitForInitialHistory = async (signal?: AbortSignal) => {
    while (timeline.state() === "loading") {
      signal?.throwIfAborted();
      await delay(30);
    }
    signal?.throwIfAborted();
    if (timeline.state() === "error") throw new Error(timeline.error() ?? "Could not load session history");
  };

  /** Loads every older page (Find searches the whole chat; a jump needs its prompt loaded). */
  const loadOlderUntil = async (done: () => boolean, signal?: AbortSignal) => {
    while (!done() && timeline.hasOlder()) {
      signal?.throwIfAborted();
      if (timeline.loadingOlder()) {
        await delay(30);
        continue;
      }
      const before = timeline.messages().length;
      await timeline.loadOlder();
      if (timeline.messages().length === before && timeline.hasOlder()) throw new Error("Could not load older messages");
    }
  };

  /** Shows a loaded item: scrolls its row into view. */
  const revealItem = (itemId: string, viewPosition = 0.3, viewOffset = 0): boolean => {
    const index = rowIndex((row) => row.item.id === itemId);
    if (index < 0) return false;
    sendFollow = cancelSendFollow();
    list?.scrollToIndex({ index, animated: false, viewPosition, viewOffset });
    return true;
  };

  // ---- Find in chat (⌘F) ----
  const streamItems = () => [...snapshot().items, ...snapshot().head];
  // The source scrolls the match's range to the middle (`scrollIntoView({ block: "center" })`). Rows out of
  // view aren't laid out, so a reveal scrolls the row in first, then places the range once the marked text
  // reports its layout (the mark changes the text, so a layout follows). A mark in a reply's Markdown text
  // (a TextView `highlight` part) reports none: its row is what scrolls into view.
  let textRevealPending = false;
  cleanup(
    env.view.onFindMarkLayout((layout) => {
      if (!textRevealPending || !list) return;
      textRevealPending = false;
      void revealTextRange({ list, text: layout.text, lines: layout.lines, start: layout.start, end: layout.end, content: layout.content });
    }),
  );
  const find = new ChatFindModel({
    search: async (query, signal) => {
      await waitForInitialHistory(signal);
      await loadOlderUntil(() => false, signal);
      const locations = [];
      for (const item of streamItems()) {
        const count = itemMatchCount(item, query);
        if (count) locations.push({ itemID: item.id, count });
      }
      return { epoch: epoch(), locations };
    },
    // Every page is loaded by the search, so a located message is always at hand.
    load: async () => undefined,
    reveal: async (itemId, query, occurrence) => {
      cancelRestore();
      const item = streamItems().find((candidate) => candidate.id === itemId);
      const count = item ? itemMatchCount(item, query) : 0;
      if (!count) return { occurrence: 0, count: 0 };
      const index = occurrence < 0 ? count - 1 : Math.min(occurrence, count - 1);
      textRevealPending = true;
      env.view.setFindMark({ itemId, query, occurrence: index });
      if (!revealItem(itemId)) {
        textRevealPending = false;
        throw new Error("The match is not on screen");
      }
      return { occurrence: index, count };
    },
    clear: () => {
      textRevealPending = false;
      env.view.setFindMark(null);
    },
  });
  cleanup(() => find.dispose());
  const findOpen = () => find.state().open;
  const EMPTY_FIND_ITEMS: readonly { id: string }[] = [];
  // iOS and Android have no chat find. While the find bar is closed only a history
  // change matters; the open bar follows the live stream.
  effect(() => {
    if (!isDesktop) return;
    const current = epoch();
    if (!findOpen()) find.updateHistory(current, EMPTY_FIND_ITEMS);
    else find.updateHistory(current, streamItems());
  });
  // The keys are the chat's only while its pane is interactive (`usePaneFocus`
  // isInteractive), so ⌘F in a focused side panel goes to the panel.
  const pane = usePaneFocus();
  effect(() => {
    if (!isDesktop || !pane.interactive()) return;
    cleanup(keymap.bind("mod+f", () => {
      cancelRestore();
      find.open();
    }, { when: "always", overFocused: true }));
  });
  effect(() => {
    if (!findOpen() || !pane.interactive()) return;
    const off = keymap.bind(
      { escape: () => find.close(), "mod+g": find.next, "mod+shift+g": find.previous, "shift+enter": find.previous },
      { when: "always", overFocused: true },
    );
    cleanup(off);
  });

  // ---- The chat outline and the prompt jump picker ----
  const pickerOpen = signal(false);
  const promptIndex = signal<KeptPromptIndex | null>(keptPromptIndexes.get(timeline)?.index ?? null);
  const promptsLoading = signal(false);
  const promptsFailed = signal(false);
  let indexRead = 0;
  const latestPromptKey = computed(() => {
    const current = snapshot();
    for (let i = current.head.length - 1; i >= 0; i--) {
      const item = current.head[i]!;
      if (item.kind === "user_message" && !item.agentEvent) return item.id;
    }
    for (let i = current.items.length - 1; i >= 0; i--) {
      const item = current.items[i]!;
      if (item.kind === "user_message" && !item.agentEvent) return item.id;
    }
    return null;
  });
  const readIndex = async () => {
    const read = ++indexRead;
    const latest = untracked(latestPromptKey);
    promptsLoading.set(true);
    promptsFailed.set(false);
    try {
      const next = await readPromptIndex({ host: env.host, sessionID: timeline.sessionID, epoch: () => untracked(epoch), kept: untracked(promptIndex) });
      if (read === indexRead) {
        promptIndex.set(next);
        keptPromptIndexes.set(timeline, { index: next, latest });
      }
    } catch (error) {
      if (read !== indexRead) return;
      if (error instanceof HistoryChangedError) {
        void readIndex();
        return;
      }
      promptsFailed.set(true);
    } finally {
      if (read === indexRead) promptsLoading.set(false);
    }
  };
  // `native-prompt-index` is keyed by the epoch and the latest prompt: a new prompt reads again. Only the
  // wide desktop's rail reads it as the chat runs; elsewhere the jump picker reads it while it is open
  // (see `shouldReadPromptIndex`).
  effect(() => {
    if (!ready() || !env.host.connected() || !((isDesktop && !isCompact()) || pickerOpen())) return;
    const current = epoch();
    const latest = latestPromptKey();
    untracked(() => {
      // The index shown is current while the epoch and the latest prompt are the ones it was read at.
      const kept = keptPromptIndexes.get(timeline);
      if (kept && promptIndex() === kept.index && kept.index.epoch === current && kept.latest === latest) return;
      void readIndex();
    });
  });
  // The same prompts are the same index: a streamed delta (a new inbox read) leaves the rail as it is.
  const visiblePrompts = computed(
    () =>
      visiblePromptIndex(promptIndex(), timeline.inbox(), timeline.info()?.revert as { messageID?: string } | undefined, timeline.messageIDs()),
    { equals: (a, b) => a === b || (!!a && !!b && a.epoch === b.epoch && sameElements(a.prompts, b.prompts)) },
  );
  const prompts = () => visiblePrompts()?.prompts ?? [];
  // rail.tsx: iOS and Android navigate the transcript by scrolling, so there is no rail.
  const railShown = () => isDesktop && paneWidth() >= CHAT_OUTLINE_MIN_PANEL_WIDTH && prompts().length >= 2;
  // `listContentContainer` pads the composer's side padding (`chatColumnSidePadding`); a phone's transcript pads
  // `PHONE_TRANSCRIPT_TEXT_INSET` more (the mockup's `.ph-tx`): text 14 in, pending cards at the composer's 8.
  const sideGutter = () => chatColumnSidePadding(isCompact()) + (isNative && isCompact() ? PHONE_TRANSCRIPT_TEXT_INSET : 0);
  // A phone's pending cards run at the composer's padding (the mockup's `.pdock`): the text's inset out of its gutter.
  const pendingBleed = () => (isNative && isCompact() ? PHONE_TRANSCRIPT_TEXT_INSET : 0);
  const columnMaxWidth = (): number | null => chatWidthMax(appearanceSettings().chatWidth);
  const gutters = () => (railShown() ? chatColumnRailGutters(paneWidth(), columnMaxWidth()) : { left: sideGutter(), right: sideGutter() });
  // The rail lanes: the list's content, Scroll to bottom and the session's composer lane.
  const railInsets = computed(() => (railShown() ? gutters() : null), {
    equals: (a, b) => a === b || (!!a && !!b && a.left === b.left && a.right === b.right),
  });
  effect(() => {
    const insets = railInsets();
    untracked(() => props.onColumnInsetsChange?.(insets));
  });
  // Pending cards that end the transcript sit docked: DOCK_GAP over the pills or the composer, with no list padding under them.
  const cardsEndStream = () => requestsShown() && !footerShown();
  // A turn footer at the tail already leaves TURN_FOOTER_BOTTOM_SPACING, unless pending
  // cards follow it.
  const tailInset = () =>
    cardsEndStream()
      ? (props.bottomOverlayRailHeight ?? 0) + DOCK_GAP
      : bottomOverlayTailInset(
          props.bottomOverlayTailClearance ?? 0,
          (running() || layout().auxiliaryTurnFooter) && !requestsShown() ? TURN_FOOTER_BOTTOM_SPACING : 0,
        );
  // Scroll to bottom clears the pills (the control clearance) and, while cards end the transcript, the cards docked above
  // them: DOCK_GAP over their top, and never out of the list. The lift shrinks as the reader scrolls up and the cards ride
  // toward the viewport's bottom (by the distance from the transcript's end), and falls back to the composer's clearance
  // once they are off screen. A control over the list takes the wheel, so the disc never sits over the list's centre, where
  // a wheel notch or a drag starts: when it would, it rises to just above that line.
  const pendingHeight = signal(0);
  const listHeight = computed(() => metrics().viewportHeight);
  const controlOffset = () => {
    const clear = Math.max(SCROLL_TO_BOTTOM_OFFSET, props.bottomOverlayControlClearance ?? 0);
    if (!cardsEndStream()) return clear;
    const m = metrics();
    const distanceFromEnd = m.endDistance;
    const inList = listHeight() - jumpButtonSize() - SCROLL_TO_BOTTOM_OFFSET;
    const lift = tailInset() + pendingHeight() + DOCK_GAP - distanceFromEnd;
    const centre = listHeight() / 2;
    const overCentre = lift <= centre && lift + jumpButtonSize() >= centre;
    return Math.max(clear, Math.min(overCentre ? centre + 1 : lift, inList));
  };

  // The remembered reading position: the message at the viewport's top, read as the list scrolls.
  const readingMessageID = signal<string | null>(null);
  // The rail's current prompt: the last prompt whose top sits at or above a reading line a quarter
  // down the viewport (`READING_LINE_FRACTION`). The List's measured scroll position says which row
  // the viewport starts in and how far it cuts into it; the reading line then walks the measured
  // heights rows report on layout. Estimated heights above the viewport are never summed. At the
  // list's end the newest prompt is current.
  const readingLineMessageID = signal<string | null>(null);
  const rowHeights = new Map<string, number>();
  let readingPosition: { index: number; offset: number } | null = null;
  let readingViewportHeight = 0;
  let readingTopRow: number | null = null;
  let measuring = false;
  let measureAgain = false;
  let readingDisposed = false;
  cleanup(() => {
    readingDisposed = true;
    measureAgain = false;
  });
  const rowHeight = (row: ReadingLineRowLike) => (row.item.id ? rowHeights.get(row.item.id) : undefined);
  const showReadingLine = (position: { index: number; offset: number }) => {
    if (!railShown() || readingViewportHeight <= 0) return;
    const messageId = readingMessageIDAtLine(
      untracked(rows),
      rowHeight,
      position.index,
      position.offset,
      readingViewportHeight * READING_LINE_FRACTION,
    );
    if (messageId && messageId !== untracked(readingLineMessageID)) readingLineMessageID.set(messageId);
  };
  // Measured when the rail appears, when a new row becomes the topmost visible one, and as the list
  // scrolls (one measurement in flight at a time: a scroll during a measurement asks for one more
  // once it lands). The list reports viewability only when the visible range changes, and the
  // reading line moves inside that range as the reader scrolls.
  const measureReading = () => {
    if (!list) return;
    if (measuring) {
      measureAgain = true;
      return;
    }
    measuring = true;
    void list
      .measureScrollPosition()
      .then((position) => {
        if (!position || readingDisposed) return;
        readingPosition = position;
        const messageId = readingMessageIDAtOrBefore(untracked(rows), position.index);
        if (messageId) {
          if (messageId !== untracked(readingMessageID)) readingMessageID.set(messageId);
          noteReading(messageId);
        }
        showReadingLine(position);
      })
      .finally(() => {
        measuring = false;
        if (measureAgain && !readingDisposed) {
          measureAgain = false;
          measureReading();
        }
      });
  };
  const updateReadingFromViewable = (viewableItems: readonly ViewableIndexLike[]) => {
    // No row on screen (a footer or pending cards taller than the viewport): the report names no
    // reading row, so measure it instead, clamped to the rows as before. A short viewport reaches
    // this state headlessly, but no test can tell the fallback apart from the old clamp.
    if (!viewableItems.length) {
      measureReading();
      return;
    }
    const messageId = readingMessageIDFromViewable(untracked(rows), viewableItems);
    if (messageId && messageId !== untracked(readingMessageID)) readingMessageID.set(messageId);
    noteReading(messageId);
    let first: number | null = null;
    for (const token of viewableItems) if (first === null || token.index < first) first = token.index;
    if (first !== null && first !== readingTopRow) {
      readingTopRow = first;
      if (railShown()) measureReading();
    }
  };
  const onRowLayout = (id: string, height: number) => {
    if (rowHeights.get(id) === height) return;
    rowHeights.set(id, height);
    if (readingPosition) showReadingLine(readingPosition);
  };
  const onReadingScroll = (viewportHeight: number) => {
    readingViewportHeight = viewportHeight;
    if (railShown()) measureReading();
    scheduleCapture();
  };
  model.onRowLayout = onRowLayout;
  const activePromptID = computed(() => {
    const allPrompts = prompts();
    if (!allPrompts.length) return null;
    return nearBottom()
      ? allPrompts[allPrompts.length - 1]!.messageID
      : resolveActivePromptID(allPrompts, readingLineMessageID(), timeline.messageIDs());
  });
  effect(() => {
    if (railShown()) untracked(measureReading);
  });

  // ---- Reading position ----
  // The stored row, else (its id changed: a run of calls that grew) the first row of its message, placed as a jump is.
  const restoreRow = computed(() => {
    const target = restoreTarget();
    if (!restoring() || !target) return false;
    return findRow((row) => row.item.id === target.row) ?? (target.message ? findRow((row) => row.item.messageId === target.message) : undefined);
  });
  let restoreStarted = false;
  let restoreDeadline: ReturnType<typeof setTimeout> | undefined;
  const finishRestore = () => {
    clearTimeout(restoreDeadline);
    restoring.set(false);
  };
  const cancelRestore = () => {
    if (!untracked(restoring)) return;
    finishRestore();
    remember(null);
  };
  const armRestoreDeadline = () => {
    clearTimeout(restoreDeadline);
    restoreDeadline = setTimeout(cancelRestore, READING_RESTORE_MS);
  };
  if (restoreTarget()) armRestoreDeadline();
  else if (!readingPositionsLoaded())
    void whenReadingPositionsLoaded().then(() => {
      if (readingDisposed || !untracked(restoring)) return;
      const target = recallReadingPosition(restoreKey);
      if (!target) {
        finishRestore();
        return;
      }
      timeline.keepReadingFrom(target.message);
      restoreTarget.set(target);
      armRestoreDeadline();
    });
  // The place as the reader leaves it is committed from the list's own measure, not per scroll event: while the reader
  // scrolls, one sample every READING_CAPTURE_MS (the timer runs from a scroll event to the first quiet tick); at rest, none.
  let captureTimer: ReturnType<typeof setTimeout> | undefined;
  let scrolledSinceCapture = false;
  let committed: ReadingPosition | null = null;
  const capture = async () => {
    if (!list || readingDisposed || untracked(restoring)) return;
    const position = await list.measureScrollPosition();
    if (!position || readingDisposed || untracked(restoring)) return;
    const source = untracked(rows);
    const row = source.at(position.index);
    committed =
      untracked(nearBottom) || !row?.item.id
        ? null
        : {
            row: row.item.id,
            message: row.item.messageId ?? readingMessageIDAtOrBefore(source, position.index),
            // Before the first row (a header, padding) the viewport's top is at that row's start.
            offset: Math.max(0, position.offset),
          };
    remember(committed);
  };
  const removeReadingSource = registerReadingSource(capture);
  const captureTick = () => {
    captureTimer = undefined;
    if (!scrolledSinceCapture || readingDisposed) return;
    scrolledSinceCapture = false;
    void capture();
    captureTimer = setTimeout(captureTick, READING_CAPTURE_MS);
  };
  const scheduleCapture = () => {
    scrolledSinceCapture = true;
    if (captureTimer === undefined) captureTimer = setTimeout(captureTick, READING_CAPTURE_MS);
  };
  // Leaving: the last committed place while it still names the reading message, else that message's first row.
  const leavingPosition = (): ReadingPosition | null => {
    if (untracked(nearBottom)) return null;
    const message = untracked(readingMessageID);
    if (committed && committed.message === message) return committed;
    return message ? { row: message, message, offset: PROMPT_JUMP_TOP_INSET } : null;
  };
  const noteReading = (messageId: string | null) => {
    if (!messageId || untracked(restoring)) return;
    timeline.keepReadingFrom(untracked(nearBottom) ? null : messageId);
    scheduleCapture();
  };
  const placeReadingPosition = async () => {
    for (let pages = 0; untracked(restoring) && !restoreRow() && timeline.hasOlder();) {
      if (timeline.olderError() || pages >= READING_RESTORE_PAGES) break;
      if (timeline.loadingOlder()) {
        await delay(30);
        continue;
      }
      pages++;
      await timeline.loadOlder();
      // A page that landed is progress: the wait is READING_RESTORE_MS for the next one, not for all of them.
      if (untracked(restoring)) armRestoreDeadline();
    }
    // A jump starts from estimated heights: the target is placed once, after a frame, and a frame after that lets it paint.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (!untracked(restoring)) return;
    const row = restoreRow();
    if (row) revealItem(row.item.id, 0, -PROMPT_JUMP_TOP_INSET);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    // The jump went by estimated heights, and the row is measured now: the viewport's top goes the stored distance past
    // its start, as the reader left it (a view offset moves the row the other way). A row of the message that is not the
    // stored one stays placed as a jump is.
    const target = restoreTarget();
    const placed = untracked(restoring) ? restoreRow() : false;
    if (placed && target && placed.item.id === target.row && target.offset > 0) {
      revealItem(placed.item.id, 0, -target.offset);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  };
  effect(() => {
    if (!restoring() || restoreStarted || !restoreTarget()) return;
    if (!restoreRow() && timeline.state() === "error") {
      cancelRestore();
      return;
    }
    if (!restoreRow() && !ready()) return;
    restoreStarted = true;
    untracked(() => {
      void placeReadingPosition().then(finishRestore, finishRestore);
    });
  });
  cleanup(() => {
    clearTimeout(captureTimer);
    removeReadingSource();
    if (!untracked(restoring)) remember(leavingPosition());
    finishRestore();
  });
  // The app leaves the foreground (a phone's task switch, a quit that follows): the place goes to Storage now, not 500 ms on.
  effect(() => {
    if (appLifecycle() === "active") return;
    untracked(() => void flushReadingPositions());
  });

  // ---- Disclosure hold (agent-stream-disclosure.md) ----
  let queuedDisclosure = Promise.resolve();
  let disclosureEpoch = 0;
  let interruptDisclosure: (() => void) | undefined;
  const cancelDisclosure = () => {
    sendFollow = cancelSendFollow();
    disclosureEpoch++;
    interruptDisclosure?.();
  };
  const holdDisclosure = async (request: DisclosureHoldRequest, epoch: number) => {
    const viewport = list;
    if (!viewport || epoch !== disclosureEpoch) {
      request.apply();
      return;
    }

    let stopped = false;
    const interrupted = new Promise<null>((resolve) => {
      interruptDisclosure = () => {
        stopped = true;
        resolve(null);
      };
    });
    // A recycled trigger or a stalled native measurement can never prevent the toggle.
    const timeout = setTimeout(interruptDisclosure!, 120);
    const measure = async <T,>(read: () => Promise<T>): Promise<T | null> => {
      try {
        return await Promise.race([read(), interrupted]);
      } catch {
        return null;
      }
    };
    const edgeY = (box: { pagePosition: { y: number }; bounds: { size: { height: number } } }) =>
      box.pagePosition.y + (request.edge === "bottom" ? box.bounds.size.height : 0);
    try {
      const initial = await measure(() => Promise.all([request.trigger.measure(), viewport.measureScrollPosition()]));
      const before = initial?.[0];
      const start = initial?.[1];
      request.apply();
      // Correct in the commit that applies the change (the List handles the command after it
      // measures this commit's rows), so the first painted frame holds the trigger in place.
      if (before && start && !stopped) viewport.scrollToIndex({ index: start.index, viewOffset: -(start.offset + (request.shift ?? 0)), animated: false });
      if (!before || stopped) return;

      // Correct as soon as the trigger moves, then give late layout at most a few frames.
      // A streaming tail can continue growing throughout; it doesn't have to become still.
      let quietFrames = 0;
      let lastCorrection: { index: number; offset: number; moved: number } | undefined;
      for (let frame = 0; frame < 5 && quietFrames < 2; frame++) {
        await Promise.race([new Promise<void>((resolve) => requestAnimationFrame(() => resolve())), interrupted]);
        if (stopped) return;
        const next = await measure(() => Promise.all([viewport.measureScrollPosition(), request.trigger.measure()]));
        if (!next || stopped) return;
        const [position, trigger] = next;
        if (!position || !trigger) return;
        const moved = edgeY(trigger) - edgeY(before);
        if (Math.abs(moved) <= 0.5) {
          quietFrames++;
          continue;
        }
        if (lastCorrection?.index === position.index && lastCorrection.offset === position.offset && lastCorrection.moved === moved)
          return; // The list clamped the previous correction.
        lastCorrection = { ...position, moved };
        quietFrames = 0;
        viewport.scrollToIndex({ index: position.index, viewOffset: -(position.offset + moved), animated: false });
      }
    } finally {
      clearTimeout(timeout);
      interruptDisclosure = undefined;
    }
  };
  cleanup(env.view.onDisclosureHold((request) => {
    cancelRestore();
    const epoch = disclosureEpoch;
    queuedDisclosure = queuedDisclosure
      .then(() => holdDisclosure(request, epoch))
      .catch((error: unknown) => {
        console.warn("Disclosure toggle failed", error);
      })
      .finally(() => env.view.endDisclosureHold());
  }));
  cleanup(cancelDisclosure);

  // A jump's target: the row of the tool call `callID` of `messageID` (its tool row, or the group
  // hosting it when folded), else the first row of `messageID` itself.
  const jumpTargetOf = (messageID: string, callID?: string) => {
    if (callID) {
      const direct = findRow((row) => isJumpToolCall(row.item, messageID, callID));
      if (direct) return { row: direct, groupId: undefined as string | undefined };
      // Folded into a tool call group: its host row opens the group holding the call.
      const source = rows();
      for (let index = 0; index < source.length; index++) {
        const host = source.at(index)!;
        const group = presentation().groupsByHostId.get(host.item.id);
        if (group?.run.calls.some((call) => isJumpToolCall(call, messageID, callID))) return { row: host, groupId: host.item.id };
      }
    }
    const first = findRow((row) => isJumpMessage(row.item, messageID));
    return first ? { row: first, groupId: undefined as string | undefined } : undefined;
  };
  /** Scrolls to a message (or its tool call) and tints the row surface2 for 1.2 s unless Reduce Motion is on. */
  const jumpToMessage = async (messageID: string, callID?: string): Promise<boolean> => {
    cancelRestore();
    try {
      await waitForInitialHistory();
      await loadOlderUntil(() => jumpTargetOf(messageID, callID) !== undefined);
    } catch {
      // A jump whose window failed to load lands nowhere (false below).
    }
    const target = jumpTargetOf(messageID, callID);
    if (!target) return false;
    if (target.groupId) {
      const group = presentation().groupsByHostId.get(target.groupId);
      env.view.setGroupExpanded(target.groupId, true, (group?.run.calls.length ?? 0) >= INLINE_GROUP_VIRTUALIZE_CALLS);
    }
    if (!revealItem(target.row.item.id, 0, -PROMPT_JUMP_TOP_INSET)) return false;
    clearTimeout(jumpTintTimer);
    jumpTintTimer = undefined;
    if (reduceMotion()) {
      jumpTint.set(null);
    } else {
      const tintedId = target.row.item.id;
      jumpTint.set(tintedId);
      jumpTintTimer = setTimeout(() => {
        jumpTintTimer = undefined;
        if (untracked(jumpTint) === tintedId) jumpTint.set(null);
      }, JUMP_TINT_MS);
    }
    return true;
  };
  cleanup(registerStreamJumper({ hostId: env.host.id, sessionId: timeline.sessionID }, jumpToMessage));

  // Follows the stream to its end: a prompt went out, or the work dock jumps here (registerStreamEnd).
  const scrollToEnd = (animated = true) => {
    cancelRestore();
    sendFollow = sendScrollToEnd();
    list?.scrollToEnd({ animated });
  };
  cleanup(registerStreamEnd({ hostId: env.host.id, sessionId: timeline.sessionID }, scrollToEnd));

  // A prompt went out: follow the transcript to its very end. The List drops an animated scrollToEnd's end target when
  // its rows change (NSH core/list.rs `ListState::splice`) and follows a growing end only from the end itself, so the
  // prompt's row or the reply's first rows arriving while the scroll still moves left it short of them. Until the list
  // is at its end, each new last row scrolls to the end again, a frame later, once the List has taken the rows. Streamed
  // text only grows the last row, which the List follows at its end by itself. A scroll of the reader's stops it.
  const lastRow = computed(() => lastRowKey(rows()));
  effect(() => {
    lastRow();
    if (!sendFollow.following) return;
    requestAnimationFrame(() => {
      if (!sendFollow.following) return;
      const step = followSentRow(sendFollow, untracked(metrics).endDistance);
      sendFollow = step.state;
      if (step.scroll) list?.scrollToEnd({ animated: true });
    });
  });

  props.controller?.({
    scrollToEnd,
    openPromptJump: () => pickerOpen.set(true),
    jumpToMessage,
  });

  // A flick toward older messages closes the software keyboard. Native only: the desktop and the web have no
  // software keyboard to close.
  const keyboardDismiss = isNative ? createScrollKeyboardDismiss(ScrollKeyboardDismissContext()) : null;
  return (
    <TimelineContext.Provider value={env}>
      <View
        class="flex-1 bg-surface0"
        testID={props.testID ?? "agent-stream"}
        onTouchStartCapture={cancelRestore}
        onKeyDown={(event) => {
          cancelRestore();
          if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(event.key)) cancelDisclosure();
        }}
        onLayout={(event) => {
          const width = event.bounds.size.width;
          if (width > 0 && width !== untracked(paneWidth)) paneWidth.set(width);
          const height = event.bounds.size.height;
          if (height > 0 && height !== untracked(metrics).viewportHeight) {
            const hadHeight = untracked(metrics).viewportHeight > 0;
            metrics.set({ ...untracked(metrics), viewportHeight: height });
            readingViewportHeight = height;
            if (hadHeight && untracked(nearBottom)) repinToTail();
          }
        }}
      >
        <List
          ref={(node) => (list = node)}
          each={rows()}
          keyExtractor={rowKey}
          alignment="bottom"
          estimatedItemSize={72}
          // The desktop's forward list pads 18 above and below; the native list pads none but the floating
          // header's height above (`topOverlayInset`).
          contentStyle={{
            paddingTop: isNative ? (props.topOverlayInset ?? 0) : 18,
            paddingBottom: isNative || cardsEndStream() ? 0 : 18,
            paddingLeft: gutters().left,
            paddingRight: gutters().right,
          }}
          // use-scroll-keyboard-dismiss.ts: iOS "interactive" pulls the keyboard down under a drag that reaches it. Android
          // stays "none" on purpose: "on-drag" would close the keyboard on the first pixel of any peek-scroll while
          // composing (#2417). Its flick toward older messages closes the keyboard instead (the handlers below).
          keyboardDismissMode={scrollKeyboardDismissMode(isIOS)}
          onWheel={() => {
            cancelRestore();
            cancelDisclosure();
          }}
          onScrollDragStart={(event) => {
            cancelRestore();
            cancelDisclosure();
            keyboardDismiss?.onScrollDragStart(event);
          }}
          onScrollDragEnd={keyboardDismiss?.onScrollDragEnd}
          // Rows hold controls that work with the keyboard up (a pending question's options under
          // its own input): "never" would spend the first tap on dismissing the keyboard; "handled" still dismisses
          // it for taps on plain content.
          keyboardShouldPersistTaps={isNative ? "handled" : undefined}
          // The themed overlay bar on every platform.
          scrollbar={SCROLLBAR_THEME}
          // A mouse wheel's notches glide (eased over 100–200 ms, a run of notches one motion) and go as far as
          // Chromium's (CHROMIUM_WHEEL_LINE); NSH's default lands each
          // notch at once on macOS, a quarter as far. Trackpads keep their own momentum. Reduce Motion turns the
          // glide off and keeps the distance, as Chromium does. iOS, Android and the web ignore both.
          smoothWheel
          wheelLineHeight={CHROMIUM_WHEEL_LINE}
          onLoadMoreAtStart={loadOlder}
          // Any visible pixel counts (threshold 0): the first viewable row is the row at the
          // viewport's top, partly scrolled off included, as measuring the top edge read it.
          viewabilityConfig={{ itemVisibleThreshold: 0 }}
          onViewableItemsChange={(info) => {
            viewableCount.set(info.viewableItems.length);
            updateReadingFromViewable(info.viewableItems);
          }}
          onScroll={(event) => {
            const wasNearBottom = untracked(nearBottom);
            const write = nearBottomWrite(untracked(nearBottom), event.contentSize.height, event.size.height, event.offset.y);
            if (write !== null) nearBottom.set(write);
            const m = untracked(metrics);
            // Only what pagination, layout and Scroll to bottom read is written: past the start threshold and two viewports
            // from the end the distances read the same, so a glide in the middle of the transcript writes nothing and no
            // commit runs per scroll frame.
            const resized = m.viewportHeight > 0 && event.size.height !== m.viewportHeight;
            const offsetY = historyStartDistance(event.offset.y);
            const offsetKey = untracked(progressKey);
            const endDistance = transcriptEndDistance(event.contentSize.height, event.size.height, event.offset.y);
            if (m.offsetY !== offsetY || m.offsetKey !== offsetKey || m.viewportHeight !== event.size.height || m.endDistance !== endDistance)
              metrics.set({ offsetY, offsetKey, viewportHeight: event.size.height, endDistance });
            sendFollow = sendFollowReachedEnd(sendFollow, endDistance);
            if (resized && wasNearBottom) repinToTail();
            onReadingScroll(event.size.height);
            keyboardDismiss?.onScroll(event);
          }}
          header={
            <View class="h-8 shrink-0 items-center justify-center" testID="older-history-slot">
              <If when={timeline.loadingOlder()}>
                <View testID="load-older-history-spinner">
                  <Spinner size="small" color="foreground-muted" />
                </View>
              </If>
            </View>
          }
          footer={
            <View class={COLUMN}>
              <If when={running()}>
                <View class="mt-5 px-2">
                  <RunningTurnFooter turnId={snapshot().turnId} />
                </View>
              </If>
              <If when={!running() && layout().auxiliaryTurnFooter}>
                <CompletedTurnFooterRow host={() => layout().auxiliaryTurnFooter!} model={model} />
              </If>
              {/* `renderLiveAuxiliaryNode`: the pending cards in the column (`contentWrapper`; its 8 on iOS and Android is
                  the list's side gutter here, as for the rows), 12 under the last row and 12 apart (`listHeaderContent`). */}
              <If when={requestsShown()}>
                {() => (
                  <View
                    class={cx("mt-3 max-w-(--dock-max-width) gap-3", pendingBleed() ? "self-stretch" : "w-full self-center")}
                    style={pendingBleed() ? { marginHorizontal: -pendingBleed() } : undefined}
                    onLayout={(event) => {
                      if (event.bounds.size.height !== untracked(pendingHeight)) pendingHeight.set(event.bounds.size.height);
                    }}
                    testID="agent-stream-pending-requests"
                  >
                    {props.pendingRequests!.render()}
                  </View>
                )}
              </If>
              <If when={footerShown()}>
                {() => <View class="w-full">{props.footer!.render()}</View>}
              </If>
              <If when={tailInset() > 0}>
                <View style={{ height: tailInset() }} testID="bottom-overlay-inset" />
              </If>
            </View>
          }
          style={{ flex: 1 }}
          testID="agent-stream-list"
        >
          {(row) => <StreamCell layout={row} model={model} />}
        </List>
        <If when={restoring() && !restoreRow()}>
          <View class="pointer-events-none absolute inset-0 z-40 items-center justify-center bg-surface0" testID="reading-restoration-overlay">
            <Spinner size="large" color="foreground-muted" />
          </View>
        </If>
        <If when={empty()}>
          <View class="absolute inset-x-0 bottom-0 items-center justify-center py-12" style={{ top: emptyStateTop(), pointerEvents: "none" }} testID="agent-stream-empty">
            <UiText size="base" color="foreground-muted" class="text-center" testID="agent-stream-empty-text">
              Welcome!
            </UiText>
          </View>
        </If>
        <If when={railShown()}>
          <ChatOutlineRail prompts={prompts()} activeMessageID={activePromptID()} onJumpToPrompt={(id) => void jumpToMessage(id)} />
        </If>
        <View
          class={cx(
            // Android shows and hides it at once (the source turns the fade off there).
            "absolute left-0 right-0 items-center",
            !isAndroid && "transition-opacity duration-200",
            nearBottom() || rows().length === 0 ? "pointer-events-none opacity-0" : "opacity-100",
          )}
          style={{
            bottom: controlOffset(),
            paddingLeft: railInsets()?.left ?? 0,
            paddingRight: railInsets()?.right ?? 0,
            pointerEvents: nearBottom() || rows().length === 0 ? "none" : "box-none",
          }}
          testID="scroll-to-bottom-container"
        >
          <Pressable
            class={cx("items-center justify-center rounded-(--radius-control) border border-border-accent-over-page bg-surface2 hover:bg-surface3 active:bg-surface3", jumpButtonClass())}
            hitSlop={rowIconHitSlop(jumpButtonSize())}
            accessibilityLabel="Scroll to bottom"
            testID="scroll-to-bottom-button"
            onPress={() => {
              cancelRestore();
              cancelDisclosure();
              list?.scrollToEnd({ animated: true });
            }}
          >
            <Icon name="chevron-down" size={jumpButtonGlyph()} color="foreground" />
          </Pressable>
        </View>
        <If when={findOpen()}>
          <ChatFindWidget model={find} onClose={() => find.close()} />
        </If>
        <If when={pickerOpen()}>
          <PromptJumpPicker
            index={visiblePrompts()}
            loading={promptsLoading()}
            failed={promptsFailed()}
            retry={() => void readIndex()}
            jump={(id) => void jumpToMessage(id)}
            onClose={() => pickerOpen.set(false)}
          />
        </If>
        <TimelineLightbox state={env.view.lightbox()} onClose={env.view.closeLightbox} onNavigate={env.view.navigateLightbox} />
        <ToolCallSheet
          state={env.view.toolSheet()}
          resolve={(itemId) => sheetCallOf(streamItems().find((item) => item.id === itemId), env.cwd())}
          onClose={env.view.closeToolCall}
          onDismiss={env.view.clearToolCall}
        />
      </View>
      {/* After the stream: below the list and its Scroll to bottom. */}
      <If when={timeline.olderError() !== null}>
        <TimelineSyncErrorCallout retrying={timeline.loadingOlder()} onRetry={() => void timeline.loadOlder()} />
      </If>
    </TimelineContext.Provider>
  );
}
