// The agents grid: each agent's face, name, state, last message and when it spoke. A card opens the agent's main conversation.
import { signal, View } from "nsh";
import { describeCompactTimeAgo, errorMessage, type HostStore } from "../../core";
import { Button, Pressable, StatusIndicator, touchFloorSlop, UiText, Spinner } from "../../ui";
import { agentKey } from "../agents/types";
import { AgentIcon, agentPicture } from "../agents/icon";
import { agentState, agentStateLabel } from "../agents/status";
import { previewText, sortAgents } from "./model";
import { openAgentSession } from "../agents/open";
import type { TrustmeAgentsStore } from "../agents/store";
import type { AgentView } from "../agents/types";
import { Quiet } from "./card";

export function AgentGrid(props: { host: HostStore; store: TrustmeAgentsStore }) {
  const failure = signal<string | null>(null);
  const open = (agent: AgentView) => {
    failure.set(null);
    openAgentSession(props.host, agent).catch((error: unknown) => failure.set(errorMessage(error)));
  };
  return (
    <If when={props.store.data() !== undefined} else={<AgentsWaiting host={props.host} store={props.store} />}>
      <If
        when={(props.store.data() ?? []).length > 0}
        else={<Quiet testID="trustme-dashboard-agents-empty">No agents yet.</Quiet>}
      >
        <View class="flex-row flex-wrap gap-3" testID="trustme-dashboard-agent-grid">
          <Each of={sortAgents(props.store.data() ?? [], (agent) => agentState(props.host, agent))} key={(agent) => agent.directory}>
            {(agent) => <AgentCard host={props.host} agent={agent()} onOpen={open} />}
          </Each>
        </View>
      </If>
      <If when={failure()}>
        {(message) => (
          <UiText size="sm" color="destructive-text" testID="trustme-dashboard-error">
            {message()}
          </UiText>
        )}
      </If>
    </If>
  );
}

function AgentsWaiting(props: { host: HostStore; store: TrustmeAgentsStore }) {
  return (
    <If
      when={props.store.state().phase === "error"}
      else={
        <If
          when={props.host.connected()}
          else={<Quiet testID="trustme-dashboard-offline">Your host is offline.</Quiet>}
        >
          <View class="flex-row items-center gap-2 py-3">
            <Spinner size={18} />
            <Quiet>Loading agents…</Quiet>
          </View>
        </If>
      }
    >
      <View class="flex-row items-center gap-2">
        <Quiet>Could not load agents.</Quiet>
        <Button
          size="sm"
          variant="ghost"
          hitSlop={touchFloorSlop(32)}
          testID="trustme-dashboard-agents-retry"
          onPress={() => void props.store.refresh()}
        >
          Retry
        </Button>
      </View>
    </If>
  );
}

function AgentCard(props: { host: HostStore; agent: AgentView; onOpen: (agent: AgentView) => void }) {
  const bucket = () => agentState(props.host, props.agent);
  const label = () => agentStateLabel(bucket());
  const when = () =>
    props.agent.activity.lastMessage && describeCompactTimeAgo(props.agent.activity.lastMessage.time).label;
  return (
    <Pressable
      role="button"
      accessibilityLabel={props.agent.name + ", " + label()}
      testID={"trustme-dashboard-agent-" + agentKey(props.agent)}
      highlight="surface1"
      class="gap-3 rounded-(--radius-container) border border-border bg-surface1 p-4 active:bg-surface2"
      style={{ flexGrow: 1, flexBasis: 280, minWidth: 220 }}
      onPress={() => props.onOpen(props.agent)}
    >
      <View class="flex-row items-center gap-3">
        <AgentIcon agent={props.agent} state={bucket()} size={44} />
        <View class="min-w-0 flex-1 gap-1">
          <UiText size="base" weight="medium" numberOfLines={1}>
            {props.agent.name}
          </UiText>
          <View
            class="flex-row items-center gap-1.5"
            testID={"trustme-dashboard-agent-status-" + agentKey(props.agent)}
          >
            <If when={agentPicture(props.agent)}>
              <StatusIndicator bucket={bucket()} backdrop="surface1" />
            </If>
            <UiText size="sm" color="foreground-muted" numberOfLines={1}>
              {label()}
            </UiText>
          </View>
        </View>
        <If when={when()}>
          {(text) => (
            <UiText size="xs" color="foreground-muted">
              {text()}
            </UiText>
          )}
        </If>
      </View>
      <UiText size="sm" color="foreground-muted" numberOfLines={2}>
        {previewText(props.agent) ?? "No messages yet."}
      </UiText>
    </Pressable>
  );
}
