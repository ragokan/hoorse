// One agent row of the sidebar: its face, name and age, and one line: what it asks, what it is doing, or what it said last.
import { signal, View } from "nsh";
import { isCompact, route } from "../../app";
import type { HostStore } from "../../core";
import { PRESSABLE_FOCUS_RING, Pressable, sizingClass, sizingRadius, Spinner, UiText, cx } from "../../ui";
import { AgentIcon, agentPicture } from "../agents/icon";
import { agentRunning, agentState, agentStateLabel } from "../agents/status";
import { agentKey, type AgentView } from "../agents/types";
import type { PersonView } from "../people/types";
import type { InboxItem } from "../inbox/model";
import { readWish, wishLine } from "../requests/content";
import { questionWords, trustmeRequests } from "../requests/store";
import { stepWords } from "../requests/words";
import { previewLine, relativeTime, workingLine } from "./format";

export const ROW_INSET_CLASS = sizingClass("px", { touch: 10, pointer: 8 });
const ROW_GAP_CLASS = sizingClass("pb", { touch: 3, pointer: 3 });
const ROW_CLASS = cx(
  "flex-row items-center active:bg-surface2",
  sizingClass("min-h", { touch: 68, pointer: 56 }),
  sizingRadius({ touch: "container", pointer: "stop" }),
  PRESSABLE_FOCUS_RING.inside,
);

/** The step a running turn is on, while the chat's messages are in memory. */
function runningStep(host: HostStore, agent: AgentView): string | undefined {
  const messages = (agent.mainSessionId && host.timeline(agent.mainSessionId)?.messages()) || [];
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at]!;
    if (message.type !== "assistant") continue;
    const tool = message.content.findLast((part) => part.type === "tool");
    return tool?.type === "tool" && tool.state.status !== "completed" && tool.state.status !== "error" ? stepWords(tool.name, "running") : undefined;
  }
  return undefined;
}

/** The row's line. A request says what it asks, in the words its card has. */
function rowLine(host: HostStore, agent: AgentView, waiting: InboxItem | undefined, people: readonly PersonView[], me: string | undefined): string {
  if (waiting?.kind === "question") return questionWords(waiting.form).words;
  if (waiting?.kind === "approval") return wishLine(readWish(waiting.request, trustmeRequests(host).content(waiting.request).input), waiting.request.resources);
  if (agentRunning(host, agent)) return workingLine(agent, people, me, runningStep(host, agent));
  return previewLine(agent, people);
}

export function TrustmeAgentRow(props: {
  host: HostStore;
  agent: AgentView;
  /** The first request or question this agent waits on. */
  waiting: InboxItem | undefined;
  people: readonly PersonView[];
  me: string | undefined;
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
  const line = () => rowLine(props.host, props.agent, props.waiting, props.people, props.me);
  return (
    <View class={cx(ROW_INSET_CLASS, ROW_GAP_CLASS)} testID={"trustme-agent-item-" + key()}>
      <Pressable
        role="button"
        accessibilityLabel={props.agent.name + ", " + agentStateLabel(agentState(props.host, props.agent)) + ". " + line()}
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
          <AgentIcon agent={props.agent} state={agentState(props.host, props.agent)} size={isCompact() ? 46 : 38} />
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="flex-row items-center gap-2">
              <UiText size={isCompact() ? "lg" : "base"} weight="semibold" numberOfLines={1} class="min-w-0 flex-1" testID={"trustme-agent-name-" + key()}>
                {props.agent.name}
              </UiText>
              <UiText size={isCompact() ? "base" : "compact"} color="foreground-muted" numberOfLines={1} class="shrink-0" testID={"trustme-agent-time-" + key()}>
                {relativeTime(props.agent.activity.lastMessage?.time, props.now)}
              </UiText>
            </View>
            <View class="flex-row items-center gap-2">
              <UiText size={isCompact() ? "lg" : "compact"} color="foreground-muted" numberOfLines={isCompact() ? 2 : 1} class="min-w-0 flex-1" testID={"trustme-agent-preview-" + key()}>
                {line()}
              </UiText>
              <If when={agentPicture(props.agent) && agentRunning(props.host, props.agent)}>
                <Spinner size={14} accessibilityLabel="Working" />
              </If>
            </View>
          </View>
        </View>
      </Pressable>
    </View>
  );
}
