// The sidebar's agent list: loading, error and empty states, and the agents in collapsible state groups.
import { computed, signal, View } from "nsh";
import { isCompact, showMobileAgent } from "../../app";
import type { HostStore } from "../../core";
import { Button, Icon, Pressable, ScrollArea, Spinner, UiText, PRESSABLE_FOCUS_RING, cx, sizingClass, touchFloorSlop } from "../../ui";
import { openWaiting } from "../agents/open";
import { AGENT_GROUPS, agentGroup, type AgentGroup } from "../agents/status";
import { trustmeAgents } from "../agents/store";
import type { AgentView } from "../agents/types";
import type { PersonView } from "../people/types";
import type { InboxItem } from "../inbox/model";
import { isCollapsed, toggleCollapsed } from "./groups";
import { ROW_INSET_CLASS, TrustmeAgentRow } from "./rows";


function GroupHeader(props: { group: AgentGroup; label: string; count: number }) {
  const collapsed = () => isCollapsed(props.group);
  return (
    <View class={ROW_INSET_CLASS}>
      <Pressable
        role="button"
        accessibilityLabel={props.label + ", " + props.count}
        accessibilityState={{ expanded: !collapsed() }}
        testID={"trustme-group-" + props.group}
        class={cx("flex-row items-center gap-2 rounded-(--radius-control) px-3 pt-1.5 active:bg-surface2", sizingClass("min-h", { touch: 46, pointer: 38 }), PRESSABLE_FOCUS_RING.inside)}
        onPress={() => toggleCollapsed(props.group)}
      >
        <UiText size="base" color="foreground-muted" numberOfLines={1} class="min-w-0 flex-1">
          {props.label}
        </UiText>
        <UiText size="base" color="foreground-muted" testID={"trustme-group-count-" + props.group}>
          {String(props.count)}
        </UiText>
        <Icon name={collapsed() ? "chevron-right" : "chevron-down"} size={14} color="foreground-muted" />
      </Pressable>
    </View>
  );
}

export function AgentList(props: { host: HostStore; now: () => number; peopleList: () => readonly PersonView[]; me: () => string | undefined; items: () => InboxItem[] }) {
  const store = trustmeAgents(props.host);
  const errorText = signal<string | null>(null);
  const opening = signal<string | null>(null);
  const data = () => store.data();
  const state = () => store.state();
  const groups = computed(() => {
    const byGroup: Record<AgentGroup, AgentView[]> = { needs: [], review: [], progress: [], available: [] };
    for (const agent of data() ?? []) byGroup[agentGroup(props.host, agent)].push(agent);
    for (const list of Object.values(byGroup)) list.sort(newestFirst);
    return AGENT_GROUPS.map((group) => ({ ...group, agents: byGroup[group.id] })).filter((group) => group.agents.length > 0);
  });
  const waiting = computed(() => {
    const first = new Map<string, InboxItem>();
    for (const item of props.items()) if (item.kind !== "notice" && !first.has(item.agent.directory)) first.set(item.agent.directory, item);
    return first;
  });
  const open = (agent: AgentView) => {
    if (opening()) return;
    errorText.set(null);
    opening.set(agent.directory);
    void openWaiting(props.host, agent, waiting().get(agent.directory))
      .then(() => {
        if (isCompact()) showMobileAgent();
      })
      .catch((error: unknown) => {
        errorText.set(error instanceof Error && error.message ? error.message : "Could not open this helper.");
      })
      .finally(() => opening.set(null));
  };
  return (
    <View class="min-h-0 flex-1">
      <If when={errorText()}>
        {(message) => (
          <UiText size="base" color="destructive-text" class="px-4 py-1" testID="trustme-sidebar-error">
            {message()}
          </UiText>
        )}
      </If>
      <If when={data() !== undefined} else={<ListPlaceholder host={props.host} />}>
        <ScrollArea class="min-h-0 flex-1" scrollbar={false} contentClass="gap-0.5 py-2">
          <If
            when={groups().length > 0}
            else={
              <UiText size="base" color="foreground-muted" class="px-4 py-2" testID="trustme-agents-empty">
                No helpers yet. Make one with New helper.
              </UiText>
            }
          >
            <Each of={groups()} key={(group) => group.id}>
              {(group) => (
                <View testID={"trustme-group-section-" + group().id}>
                  <GroupHeader group={group().id} label={group().label} count={group().agents.length} />
                  <If when={!isCollapsed(group().id)}>
                    <Each of={group().agents} key={(agent) => agent.directory}>
                      {(agent) => (
                        <TrustmeAgentRow
                          host={props.host}
                          agent={agent()}
                          waiting={waiting().get(agent().directory)}
                          people={props.peopleList()}
                          me={props.me()}
                          now={props.now()}
                          opening={opening() === agent().directory}
                          onOpen={() => open(agent())}
                        />
                      )}
                    </Each>
                  </If>
                </View>
              )}
            </Each>
          </If>
        </ScrollArea>
      </If>
      <If when={state().phase === "loading" && data() !== undefined}>
        <View class="absolute right-3 top-2">
          <Spinner size={14} accessibilityLabel="Loading helpers" />
        </View>
      </If>
    </View>
  );
}

function ListPlaceholder(props: { host: HostStore }) {
  const store = trustmeAgents(props.host);
  return (
    <If
      when={store.state().phase === "error"}
      else={
        <View class="items-center px-4 py-4" testID="trustme-agents-loading">
          <Spinner size={16} accessibilityLabel="Loading helpers" />
        </View>
      }
    >
      <View class="items-center gap-2 px-4 py-3" testID="trustme-agents-error">
        <UiText size="base" color="foreground-muted" class="text-center">
          Could not load your helpers.
        </UiText>
        <Button size="sm" variant="ghost" hitSlop={touchFloorSlop(32)} testID="trustme-agents-retry" onPress={() => void store.refresh()}>
          Retry
        </Button>
      </View>
    </If>
  );
}

/** Newest message first; an agent with no message yet goes after those that have one, by name. */
function newestFirst(a: AgentView, b: AgentView): number {
  const left = a.activity.lastMessage?.time ?? 0;
  const right = b.activity.lastMessage?.time ?? 0;
  return right - left || a.name.localeCompare(b.name);
}
