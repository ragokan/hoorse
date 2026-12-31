// One agent row of the sidebar: its face, name, the last message (or the folder), its age, and the agent's state.
import { signal, View } from "nsh";
import { isCompact, route } from "../../app";
import type { HostStore } from "../../core";
import {
  PRESSABLE_FOCUS_RING,
  Pressable,
  sizingClass,
  sizingRadius,
  Spinner,
  StatusBadge,
  UiText,
  cx,
} from "../../ui";
import { AgentIcon, agentPicture } from "../agents/icon";
import { agentNeedsCount, agentRunning, agentState, agentStateLabel } from "../agents/status";
import { agentKey, type AgentView } from "../agents/types";
import type { PersonView } from "../people/types";
import { previewLine, relativeTime } from "./format";

export const ROW_INSET_CLASS = sizingClass("px", { touch: 10, pointer: 8 });
// Row to row: the row's 52 pt (64 touch) plus 3 pt below it, 55 pt (67 touch): about 5% more than the first design's 52 (64).
const ROW_GAP_CLASS = sizingClass("pb", { touch: 3, pointer: 3 });
const ROW_CLASS = cx(
  "flex-row items-center active:bg-surface2",
  sizingClass("min-h", { touch: 64, pointer: 52 }),
  sizingRadius({ touch: "container", pointer: "stop" }),
  PRESSABLE_FOCUS_RING.inside,
);

/** What the second line's end shows: "Needs you", the unread count, and a spinner while a turn runs when no face shows it. */
function RowMarks(props: { host: HostStore; agent: AgentView }) {
  const needs = () => agentNeedsCount(props.host, props.agent);
  const unread = () => props.agent.activity.unread;
  return (
    <View class="shrink-0 flex-row items-center gap-1.5" testID={"trustme-agent-marks-" + agentKey(props.agent)}>
      <If when={agentPicture(props.agent) && agentRunning(props.host, props.agent)}>
        <Spinner size={14} accessibilityLabel="Working" />
      </If>
      <If when={needs() > 0}>
        <StatusBadge label={needs() > 1 ? "Needs you · " + needs() : "Needs you"} variant="warning" />
      </If>
      <If when={needs() === 0 && unread() > 0}>
        <StatusBadge label={unread() > 99 ? "99+ new" : unread() + " new"} variant="success" />
      </If>
    </View>
  );
}

function rowLabel(host: HostStore, agent: AgentView): string {
  const parts = [agent.name, agentStateLabel(agentState(host, agent)).toLowerCase()];
  if (agent.activity.unread > 0) parts.push(agent.activity.unread + " unread");
  return parts.join(", ");
}

export function TrustmeAgentRow(props: {
  host: HostStore;
  agent: AgentView;
  people: readonly PersonView[];
  now: number;
  opening: boolean;
  onOpen: () => void;
}) {
  const hovered = signal(false);
  const key = () => agentKey(props.agent);
  const selected = () => {
    const r = route();
    return r.kind === "session" && r.hostId === props.host.id && !!props.agent.mainSessionId && r.sessionId === props.agent.mainSessionId;
  };
  const strong = () => hovered() || selected();
  return (
    <View class={cx(ROW_INSET_CLASS, ROW_GAP_CLASS)} testID={"trustme-agent-item-" + key()}>
      <Pressable
        role="button"
        accessibilityLabel={rowLabel(props.host, props.agent)}
        accessibilityState={{ selected: selected(), busy: props.opening }}
        testID={"trustme-agent-row-" + key()}
        class={cx(ROW_CLASS, strong() && "bg-surface-sidebar-hover")}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        onPress={() => props.onOpen()}
      >
        <If when={selected()}>
          <View class="absolute bottom-3 left-0 top-3 w-[3px] rounded-(--radius-round) bg-accent" testID={"trustme-agent-selected-" + key()} />
        </If>
        <View class={cx("min-w-0 flex-1 flex-row items-center", sizingClass("gap", { touch: 12, pointer: 10 }), sizingClass("px", { touch: 12, pointer: 10 }))}>
          <AgentIcon agent={props.agent} state={agentState(props.host, props.agent)} size={isCompact() ? 40 : 34} />
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="flex-row items-center gap-2">
              <UiText size="base" weight={selected() || props.agent.activity.unread > 0 ? "semibold" : "medium"} color={strong() ? "foreground" : "foreground-secondary"} numberOfLines={1} class="min-w-0 flex-1" testID={"trustme-agent-name-" + key()}>
                {props.agent.name}
              </UiText>
              <UiText size="sm" color="foreground-muted" numberOfLines={1} class="shrink-0" testID={"trustme-agent-time-" + key()}>
                {relativeTime(props.agent.activity.lastMessage?.time, props.now)}
              </UiText>
            </View>
            <View class="flex-row items-center gap-2">
              <UiText size="sm" color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1" testID={"trustme-agent-preview-" + key()}>
                {previewLine(props.agent, props.people)}
              </UiText>
              <RowMarks host={props.host} agent={props.agent} />
            </View>
          </View>
        </View>
      </Pressable>
    </View>
  );
}
