import { computed, effect, type JSX, List, type ListRef, Scroll, type ScrollRef, type ViewRef, View } from "nsh";
import { isCompact } from "../../../app";
import { StatusBadge } from "../../../ui/controls/status";
import { CHROMIUM_WHEEL_LINE } from "../../../ui/controls/layout";
import { cx } from "../../../ui/controls/shared";
import { Icon, type IconName } from "../../../ui/icons/Icon";
import { UiText } from "../../../ui/text";
import { appearanceSettings, scaleFontSize } from "../../../ui/appearance";
import { formatMessageTimestamp } from "../../../core/index";
import type { AgentMessage } from "../logic/agent-message-contract";
import { createAgentMessageRowModel } from "../logic/agent-message-row-model";
import { overviewSummaryLabel } from "../logic/overview-label";
import type { OverviewSummary, OverviewToolCallGroup } from "../logic/overview-model";
import type { AgentMessageEvent } from "../logic/stream-types";
import { Pressable } from "../../../ui/controls/pressable";
import { useOptionalTimeline, useTimeline } from "../view-state";
import { ExpandableBadge, TOOL_ROW_BLEED } from "./expandable-badge";
import { rowIconHitSlop, rowIconRunHitSlop, verticalHitSlop } from "../../../ui/controls/hit-slop";
import { TurnCopyButton } from "./messages";
import { ToolCallGroupSheet } from "./tool-call-sheet";
import { useSheetHiddenBottom } from "../../../ui/mobile/bottom-sheet";

/** `TOOL_ROW_TEXT_RAIL`: from the left edge of the chat text (a tool row's icon) to where its title starts. */
const TOOL_ROW_TEXT_RAIL = 22;

/** The rail sits 6 in, under the summary row's chevron; content keeps a fixed 19 offset (12 past the rail). */
const RAIL_LEFT = 6;
const RAIL_WIDTH = 1;
const INDENT_RAIL_CONTENT_OFFSET = 19;

/** Indents opened chat rows under the summary that collapsed them, behind a vertical line. */
export function IndentRail(props: { children?: JSX.Element }) {
  return (
    <View
      class="border-l border-border-accent"
      style={{
        marginLeft: RAIL_LEFT,
        paddingLeft: INDENT_RAIL_CONTENT_OFFSET - RAIL_LEFT - RAIL_WIDTH,
        borderLeftWidth: RAIL_WIDTH,
      }}
    >
      {props.children}
    </View>
  );
}

/** An opened group scrolls inside this height. */
const TOOL_CALL_GROUP_MAX_HEIGHT = 400;

/** The opened group's calls: a scroll view that shows the newest call when one arrives. */
function InlineGroupDetails(props: { latestCallId: string; children: JSX.Element }) {
  let scroll: ScrollRef | undefined;
  let revealed: string | null = null;
  return (
    <Scroll
      ref={(node) => (scroll = node)}
      style={{ maxHeight: TOOL_CALL_GROUP_MAX_HEIGHT }}
      contentStyle={{ paddingTop: 8, paddingHorizontal: TOOL_ROW_BLEED }}
      // Glides like the message list around it (agent-stream-view.tsx).
      smoothWheel
      wheelLineHeight={CHROMIUM_WHEEL_LINE}
      testID="tool-call-group-details"
    >
      <View
        onLayout={(event) => {
          if (revealed === props.latestCallId) return;
          revealed = props.latestCallId;
          scroll?.scrollTo({ y: event.bounds.size.height, animated: false });
        }}
      >
        <IndentRail>{props.children}</IndentRail>
      </View>
    </Scroll>
  );
}

/** Groups past this many calls virtualize inline too; smaller ones keep the plain scroll view. */
export const INLINE_GROUP_VIRTUALIZE_CALLS = 40;

/**
 * An inline group of many calls: a virtualized list under the same 400 pt cap and indent rail as the
 * scroll view, so opening a 500-call group mounts only the rows near its viewport and opens at the
 * newest call.
 */
export function InlineGroupList<T extends { id: string }>(props: {
  calls: readonly T[];
  latestCallId: string;
  children: (call: () => T) => JSX.Element;
}) {
  const env = useTimeline();
  let list: ListRef | undefined;
  let revealed = "";
  effect(() => {
    const latest = props.latestCallId;
    if (!list || revealed === latest) return;
    revealed = latest;
    list.scrollToEnd({ animated: false });
  });
  return (
    <View testID="tool-call-group-details" style={{ height: TOOL_CALL_GROUP_MAX_HEIGHT }}>
      <List
        ref={(node) => (list = node)}
        viewport="own"
        each={props.calls}
        keyExtractor={(call) => call.id}
        initialScrollAtEnd
        // A disclosure hold inside the group keeps the tapped row in place; following the end during the
        // commit would scroll it away as its details open.
        maintainVisibleContentPosition={env.view.disclosureHolding() ? undefined : { autoscrollToBottomThreshold: 40 }}
        estimatedItemSize={32}
        style={{ flex: 1 }}
        contentStyle={{ paddingTop: 8, paddingHorizontal: TOOL_ROW_BLEED }}
        testID="tool-call-group-virtual-calls"
        smoothWheel
        wheelLineHeight={CHROMIUM_WHEEL_LINE}
      >
        {(call) => (
          <View
            class="border-l border-border-accent"
            style={{
              marginLeft: RAIL_LEFT,
              paddingLeft: INDENT_RAIL_CONTENT_OFFSET - RAIL_LEFT - RAIL_WIDTH,
              borderLeftWidth: RAIL_WIDTH,
            }}
          >
            {props.children(call)}
          </View>
        )}
      </List>
    </View>
  );
}

/**
 * A group's calls in the compact sheet, as a list of their own: it creates only the rows near its viewport and opens at
 * the newest call. Inline (wide layouts) a group stays a scroll view of its rows (a list inside a chat row stops the chat
 * from following its end after the group opens): a very large group uses the virtualized list above to keep its open cost
 * bounded, matching the same cap and indent.
 */
export function GroupCalls<T extends { id: string }>(props: { calls: readonly T[]; children: (call: () => T) => JSX.Element }) {
  const hiddenBottom = useSheetHiddenBottom();
  return (
    <List
      viewport="own"
      each={props.calls}
      keyExtractor={(call) => call.id}
      initialScrollAtEnd
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 40 }}
      estimatedItemSize={32}
      style={{ flex: 1 }}
      contentStyle={{ paddingHorizontal: 13, paddingTop: 8, paddingBottom: 8 + hiddenBottom() }}
      testID="tool-call-group-sheet-calls"
    >
      {props.children}
    </List>
  );
}

/** A summary of thoughts alone shows the thought glyph; any other work, the tool one. */
function summaryIcon(summary: OverviewSummary): IconName {
  const { thoughtCount, hoorseActions, ...work } = summary;
  const other = Object.values(work).reduce((sum, count) => sum + count, 0) + Object.values(hoorseActions).reduce((sum, count) => sum + count, 0);
  return thoughtCount > 0 && other === 0 ? "brain" : "wrench";
}

/**
 * A run of tool calls as one row ("Read 3 files and ran 2 commands") that opens to the calls: under the row, or on
 * compact in a sheet, with the row staying closed and its images under it.
 */
export function OverviewToolCallGroupView(props: {
  group: OverviewToolCallGroup;
  expanded: boolean;
  onExpandedChange: (groupId: string, expanded: boolean) => void;
  /** The group's tool images, under its row (`gallery`). */
  afterHeader?: JSX.Element;
  children: () => JSX.Element;
  /** Wide layouts: virtualized details for a very large group (null uses the scroll view). */
  inlineList?: () => JSX.Element | null;
}) {
  const label = () => overviewSummaryLabel(props.group.summary);
  const empty = computed(() => props.group.run.calls.every((call) => call.kind === "thought" && !call.text.trim()));
  return (
    <>
      {empty() ? null : isCompact() ? (
        <>
          <ExpandableBadge
            testID="tool-call-group"
            label={label()}
            icon={summaryIcon(props.group.summary)}
            isLoading={props.group.isLoading}
            isLive={!props.group.run.isSealed}
            isError={props.group.isError}
            isExpanded={false}
            summary
            onToggle={() => props.onExpandedChange(props.group.run.id, !props.expanded)}
          />
          {props.afterHeader}
          <ToolCallGroupSheet open={props.expanded} summary={label()} onClose={() => props.onExpandedChange(props.group.run.id, false)}>
            {props.children}
          </ToolCallGroupSheet>
        </>
      ) : (
        <ExpandableBadge
          testID="tool-call-group"
          label={label()}
          icon={summaryIcon(props.group.summary)}
          isLoading={props.group.isLoading}
          isLive={!props.group.run.isSealed}
          isError={props.group.isError}
          isExpanded={props.expanded}
          onToggle={() => props.onExpandedChange(props.group.run.id, !props.expanded)}
          renderDetails={() =>
            props.inlineList?.() ?? <InlineGroupDetails latestCallId={props.group.run.latest.id}>{props.children()}</InlineGroupDetails>
          }
          afterHeader={props.afterHeader}
          summary
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Agent message row

/** One line of row text (base × 1.4) plus 8 above and below (`rowHeight`). */
function rowHeight(): number {
  const base = scaleFontSize(appearanceSettings().uiBaseFontSize, 0, 0).base;
  return Math.round(base * 1.4) + 16;
}

function senderOf(sender: AgentMessage["sender"], group?: string) {
  if (group) return { name: group, opens: false };
  return { name: sender.title ?? sender.id, opens: true };
}

export interface AgentMessageRowProps {
  /** The stream item's id, which keys the open state. */
  id: string;
  event: AgentMessageEvent;
  sender: AgentMessage["sender"];
  text: string;
  group?: string;
  note?: string;
  timestamp: Date;
  /** Inside a group: no outer spacing. */
  nested?: boolean;
}

/**
 * A message from another agent as one quiet row: sender, what it is, and its first line (on compact,
 * on a second line under the sender, on the title's rail). A short body shows whole; a longer one opens inline. The toggle lies under the content, which lets
 * presses through, so the sender button is the toggle's sibling, not inside it.
 */
export function AgentMessageRow(props: AgentMessageRowProps) {
  const env = useOptionalTimeline();
  const model = createAgentMessageRowModel(props);
  const expanded = () => env?.view.isCallExpanded(props.id) ?? false;
  let toggleNode: ViewRef | undefined;
  const toggle = () => {
    const apply = () => env?.view.setCallExpanded({ callId: props.id, expanded: !expanded(), standalone: !props.nested });
    if (env && toggleNode) env.view.requestDisclosureHold({ trigger: toggleNode, edge: "top", apply });
    else apply();
  };
  const sender = () => senderOf(props.sender, props.group);
  const peer = () => props.event === "peer-message";
  const isOpen = () => model().collapsible && expanded();
  const shownText = () => (isOpen() ? "" : model().inlineText);
  const badge = () => model().badge;
  const toggleLabel = () => `${sender().name}${badge() ? `, ${badge()!.label}` : ""}: ${model().preview}`;
  const senderLabel = () => (peer() ? `Message from ${sender().name}` : sender().name);
  const openSender = () => (sender().opens && env?.openSession ? () => env.openSession!(props.sender.id) : undefined);
  return (
    <View testID="agent-message-row" class={cx("self-stretch", !props.nested && "mb-4 mt-2")} style={{ marginHorizontal: -TOOL_ROW_BLEED }}>
      <View class={cx("rounded-(--radius-control)", model().collapsible && "hover:bg-interaction-highlight")} style={{ paddingHorizontal: TOOL_ROW_BLEED }}>
        {model().collapsible ? (
          <Pressable
            ref={(node) => {
              toggleNode = node;
            }}
            class="absolute inset-0 rounded-(--radius-control) active:bg-interaction-highlight"
            expanded={isOpen()}
            accessibilityLabel={toggleLabel()}
            testID="agent-message-toggle"
            onPress={toggle}
          />
        ) : null}
        <View style={{ pointerEvents: "box-none" }}>
          <View class="flex-row items-start gap-1" style={{ minHeight: rowHeight(), pointerEvents: "box-none" }}>
            <Pressable
              class="group min-w-0 shrink flex-row items-center gap-2 rounded-(--radius-control) border border-transparent active:opacity-85 disabled:opacity-50"
              style={{ height: rowHeight(), paddingHorizontal: 6, marginLeft: -(6 + 1) }}
              // The row is 37 pt at the base size: the touch floor above and below it (the Mac's 28 is met).
              hitSlop={verticalHitSlop(rowHeight())}
              disabled={!openSender()}
              accessibilityLabel={peer() ? senderLabel() : `Sent by ${sender().name}`}
              testID="agent-message-sender"
              onPress={() => openSender()?.()}
            >
              <Icon name="bot" size={14} color="foreground-muted" hoverColor="foreground" />
              <UiText size="base" class="shrink" numberOfLines={1}>
                {senderLabel()}
              </UiText>
            </Pressable>
            {badge() ? (
              <View class="shrink-0 justify-center" style={{ height: rowHeight(), pointerEvents: "none" }} testID="agent-message-badge" accessibilityElementsHidden={model().collapsible}>
                <StatusBadge label={badge()!.label} variant={badge()!.tone} />
              </View>
            ) : null}
            <View class="min-w-0 flex-1" style={{ pointerEvents: "none" }} accessibilityElementsHidden={model().collapsible}>
              {!isCompact() && shownText() !== "" ? (
                <UiText size="base" color="foreground-muted" leading="base" class="py-2" numberOfLines={model().collapsible || peer() ? 1 : undefined}>
                  {shownText()}
                </UiText>
              ) : null}
            </View>
            {model().collapsible ? (
              <View class="shrink-0 flex-row items-center gap-2" style={{ height: rowHeight(), pointerEvents: "none" }} accessibilityElementsHidden>
                {!isOpen() && model().lineCount > 1 ? (
                  <UiText size="meta" color="foreground-muted">
                    {`${model().lineCount} lines`}
                  </UiText>
                ) : null}
                <Icon name={isOpen() ? "chevron-down" : "chevron-right"} size={14} color="foreground-muted" />
              </View>
            ) : null}
          </View>
          {isCompact() && shownText() !== "" ? (
            <View
              style={{ paddingLeft: TOOL_ROW_TEXT_RAIL, marginTop: -4, paddingBottom: 4, pointerEvents: "none" }}
              accessibilityElementsHidden={model().collapsible}
              testID="agent-message-preview"
            >
              <UiText size="base" color="foreground-muted" leading="base" class="py-2" numberOfLines={model().collapsible || peer() ? 1 : undefined}>
                {shownText()}
              </UiText>
            </View>
          ) : null}
        </View>
      </View>
      {isOpen() ? (
        <View style={{ paddingHorizontal: TOOL_ROW_BLEED }}>
          <IndentRail>
            <View class="gap-2" testID="agent-message-body">
              <UiText size="content" leading="content" selectable>
                {model().body}
              </UiText>
              <View class="flex-row items-center gap-2">
                <UiText size="meta" color="foreground-muted">
                  {formatMessageTimestamp(props.timestamp)}
                </UiText>
                <TurnCopyButton getContent={() => model().body} class="mt-0 self-center p-1" accessibilityLabel="Copy message" hitSlop={rowIconRunHitSlop(22, 8, "only")} />
              </View>
            </View>
          </IndentRail>
        </View>
      ) : null}
    </View>
  );
}