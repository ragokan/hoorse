// One stream item's row: `renderStreamItemContent`, `renderStreamItemWithTurnFooter` and `StreamItemWrapper`, in a recycled cell.
import { computed, type JSX, untracked, View } from "nsh";
import { isCompact } from "../../../app";
import { cx } from "../../../ui/controls/shared";
import { genuiBuild } from "../logic/genui-registry";
import { describeToolCall, type GroupableItem } from "../logic/grouping";
import { copyTextOf, type StreamLayoutItem, type TurnFooterHost } from "../logic/layout";
import { isQuestionCard } from "../logic/question-model";
import type { StreamPresentation } from "../logic/stream-presentation";
import { isAgentMessageRow, type StreamItem, type ToolCallItem } from "../logic/stream-types";
import { type TimelineEnvironment, useTimeline } from "../view-state";
import { resolveAssistantTurnForkBoundary } from "../logic/turn-boundary";
import type { AssistantForkMode } from "../rows/assistant-fork-menu";
import { collectToolImages } from "../logic/result-images";
import { ToolImages } from "../rows/tool-images";
import { AgentMessageRow, GroupCalls, INLINE_GROUP_VIRTUALIZE_CALLS, InlineGroupList, OverviewToolCallGroupView } from "../rows/groups";
import { AssistantMessage, AssistantTurnFooter, CompactionMarker, Notification, TodoListCard, UserMessage } from "../rows/messages";
import { QuestionAnswerCard } from "../rows/question-answer";
import { GROUPED_TOOL_CALL_DETAIL_MAX_HEIGHT, ThoughtRow, ToolCall, type ToolCallProps } from "../rows/tool-call";
import { isNeedsUserItem, NeedsUserRow, needsUserOfItem } from "../rows/needs-user";
import type { TurnStatsSource } from "../logic/turn-stats";
import { TurnStatsButton } from "../rows/turn-stats";

/** The chat column: as wide as the window up to the content width setting, centered. */
export const COLUMN = "w-full max-w-(--content-max-width) self-center";

/** What the rows of one stream view share. */
export interface StreamModel {
  env: TimelineEnvironment;
  presentation: () => StreamPresentation;
  stats: TurnStatsSource;
  /** The row a jump landed on (tinted surface2 until its timer clears it, or null). */
  jumpTint: () => string | null;
  /** A row's measured height changed (the rail's reading line walks measured heights only). */
  onRowLayout?: (id: string, height: number) => void;
}

/**
 * What a row draws, kept to the row's own: a row whose cell is handed another item (a list recycles its cells; a tool
 * call beside a new thought becomes a group shaped by the thought) goes a moment later, and its computeds read their
 * props once more before it does. It reads its last own value then, never another kind's fields.
 */
function ownValue<T>(read: () => T, keyOf: (value: T) => string): () => T {
  const key = untracked(() => keyOf(read()));
  return computed((own?: T): T => {
    const next = read();
    return own === undefined || keyOf(next) === key ? next : own;
  });
}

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

/** A tool call's generic row. */
function GenericToolCall(props: { item: () => ToolCallItem; maxDetailHeight?: number; standalone?: boolean; model: StreamModel }) {
  const data = () => props.item().payload.data;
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
      standalone={props.standalone}
      maxDetailHeight={props.maxDetailHeight}
    />
  );
}

/** The tool call sheet's call for a stream item: a tool call or a reasoning block. */
export function sheetCallOf(item: StreamItem | undefined, cwd: string | undefined): ToolCallProps | null {
  if (item?.kind === "thought") {
    return { itemId: item.id, toolName: "thinking", args: item.text, status: item.status === "ready" ? "completed" : "running" };
  }
  if (item?.kind !== "tool_call" || isQuestionCard(item) || needsUserOfItem(item)) return null;
  const data = item.payload.data;
  return {
    itemId: item.id,
    toolName: data.name,
    error: data.error,
    status: data.status,
    detail: data.detail,
    cwd,
    metadata: data.metadata,
  };
}

const memberKey = (call: GroupableItem) => `${call.kind}:${call.id}`;

/** A call in an opened group. A list recycles its cells, so a call is keyed by its kind and id: a cell gets a new row when handed another kind. */
function GroupMember(props: { call: () => GroupableItem; model: StreamModel }) {
  const key = computed(() => memberKey(props.call()));
  return (
    <Each of={[key()]} key={(value) => value}>
      {() => {
        const call = ownValue(props.call, memberKey);
        return <GroupMemberRow call={call} model={props.model} />;
      }}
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
  const group = computed(() => props.model.presentation().groupsByHostId.get(id));
  const env = props.model.env;
  const groupExpanded = () => env.view.expandedGroups().has(id);
  const groupCalls = () => (group()?.run.calls ?? []).filter((call) => call.kind !== "thought" || call.text.trim());
  const calls = computed(() => (groupExpanded() ? groupCalls() : []));
  // Whether the details use the virtualized list is decided when the group opens and kept until it closes,
  // so a group opened below the threshold streams as a plain scroll view (no remount at 40) and the next
  // open uses the list if it has grown.
  const virtualInline = computed(() => env.view.isGroupVirtual(id));
  const single = () => {
    const item = ownValue(props.item, (value) => value.kind);
    if (untracked(item).kind === "thought") {
      const thought = item as () => Extract<StreamItem, { kind: "thought" }>;
      return <ThoughtRow itemId={id} text={thought().text} status={thought().status} />;
    }
    const call = item as () => ToolCallItem;
    return (
      <>
        <SingleToolCall item={call} model={props.model} />
        {/* Trustme's GenUI rows draw their own pictures (show_image); every other call keeps the strip. */}
        {untracked(() => genuiBuild()?.isTool(describeToolCall(call()).name)) ? null : <ToolImages images={call().images} />}
      </>
    );
  };
  return (
    // The narrowed accessor keeps the last group while this branch is disposed: a dispose that
    // clears the timeline's state re-runs the child's getters before the branch is unmounted.
    <If when={group()} else={<Each of={[props.item().kind]} key={(kind) => kind}>{single}</Each>}>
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
  const item = computed(() => props.layout().item);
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
export function CompletedTurnFooterRow(props: { host: () => TurnFooterHost; model: StreamModel }) {
  const env = useTimeline();
  const reply = () => props.host().items.at(-1);
  // `handleFork`: through the reply the footer sits under, when it has an id of its own.
  const fork = () => {
    const boundary = resolveAssistantTurnForkBoundary(reply());
    const handler = env.forkTurn?.();
    return boundary && handler ? (mode: AssistantForkMode) => handler(boundary.boundaryMessageId, mode) : undefined;
  };
  const getContent = () => copyTextOf(props.host());
  const messageId = () => reply()?.messageId;
  // The stats follow every message of the chat: a streamed delta elsewhere leaves these values, and the footer, as they are.
  const durationMs = computed(() => (messageId() ? props.model.stats.durationMs(messageId()!) : undefined));
  const hasStats = computed(() => !!messageId() && props.model.stats.has(messageId()!));
  return (
    <View class={cx(COLUMN, "mt-1.5")} testID="turn-footer-row">
      <AssistantTurnFooter
        getContent={reply()?.kind === "assistant_message" ? getContent : undefined}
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
  return (
    <View
      testID="stream-row"
      onLayout={(event) => {
        const height = event.bounds.size.height;
        if (height > 0) props.model.onRowLayout?.(props.layout().item.id, height);
      }}
    >
      <StreamItemWrapper layout={props.layout}>
        <StreamRowContent layout={props.layout} model={props.model} />
      </StreamItemWrapper>
      <If when={footer()}>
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
export function StreamCell(props: { layout: () => StreamLayoutItem; model: StreamModel }) {
  const cellKey = ({ item }: StreamLayoutItem) => `${item.kind === "thought" ? "tool_call" : item.kind}:${item.id}`;
  const key = computed(() => cellKey(props.layout()));
  return (
    <Each of={[key()]} key={(value) => value}>
      {() => {
        const layout = ownValue(props.layout, cellKey);
        return <StreamRow layout={layout} model={props.model} />;
      }}
    </Each>
  );
}
