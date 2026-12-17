// The Trustme Dashboard home: a greeting, Needs You, Coming up, Today's runs and the agents grid. Each agent row or
// card opens its main conversation (`trustme.agent.main`).
import { cleanup, signal, View, type JSX } from "nsh";
import { MenuHeader, type ScreenProps } from "../../app";
import { formatTimeOfDay, useCore, type HostStore } from "../../core";
import {
  describeTrigger,
  hostAutomations,
  outcomeLabels,
  type AutomationInfo,
  type ReadState,
} from "../../core/ext";
import {
  Button,
  cx,
  Icon,
  Pressable,
  ScrollArea,
  sizingClass,
  Spinner,
  STATUS_PRESENTATION,
  StatusIndicator,
  touchFloorSlop,
  UiText,
} from "../../ui";
import { AgentIcon } from "../agents/icon";
import { openAgentSession } from "../agents/open";
import { agentBucket } from "../agents/status";
import { trustmeAgents } from "../agents/store";
import { agentKey, type AgentView } from "../agents/types";
import { PersonAvatar } from "../people/avatar";
import { trustmeHost } from "../people/host";
import { trustmePeople } from "../people/store";
import { HostOfflineNote } from "../../features/hosts/offline-note";
import { comingUp, dueLabel, needsYouAgents, todayRuns } from "./model";

export function DashboardScreen(_props: ScreenProps<"dashboard">) {
  const core = useCore();
  const host = () => trustmeHost(core);
  return (
    <View class="min-h-0 flex-1 bg-surface0" testID="trustme-dashboard">
      <MenuHeader title="Dashboard" titleTestID="trustme-dashboard-title" />
      <ScrollArea class="min-h-0 flex-1" testID="trustme-dashboard-scroll" contentClass="p-3 md:p-6">
        <View class="mx-auto w-full max-w-[960px] gap-6">
          <If
            when={host()}
            else={
              <UiText size="sm" color="foreground-muted" testID="trustme-dashboard-no-host">
                No host connected yet.
              </UiText>
            }
          >
            {(value) => <DashboardBody host={value()} />}
          </If>
        </View>
      </ScrollArea>
    </View>
  );
}

function DashboardBody(props: { host: HostStore }) {
  const agentsStore = trustmeAgents(props.host);
  cleanup(agentsStore.retain());
  const peopleStore = trustmePeople(props.host);
  cleanup(peopleStore.retain());
  const automations = hostAutomations(props.host).list();
  cleanup(automations.retain());
  const actionError = signal<string | null>(null);
  const agents = () => agentsStore.data() ?? [];
  const agentState = () => agentsStore.state();
  const me = () => {
    const payload = peopleStore.data();
    return payload ? payload.people.find((person) => person.id === payload.me) : undefined;
  };
  const rules = () => automations.data() ?? [];
  const automationState = () => automations.state();
  // A host that is away cannot make an agent's main conversation, but it opens the one the device already knows.
  const openable = (agent: AgentView) => props.host.connected() || !!agent.mainSessionId;
  const open = (agent: AgentView) => {
    actionError.set(null);
    void openAgentSession(props.host, agent).catch((error: unknown) => {
      actionError.set(error instanceof Error && error.message ? error.message : "Could not open this agent.");
    });
  };
  const needs = () => needsYouAgents(props.host, agents());
  const upcoming = () => comingUp(rules());
  const today = () => todayRuns(rules(), Date.now());
  return (
    <>
      <View class="flex-row items-center gap-3" testID="trustme-dashboard-greeting">
        <If when={me()}>{(person) => <PersonAvatar name={person().name} avatar={person().avatar} size={36} />}</If>
        <View class="min-w-0 flex-1 gap-0.5">
          <UiText size="xl" weight="semibold" numberOfLines={1} testID="trustme-dashboard-hello">
            {me() ? "Hello, " + me()!.name : "Hello"}
          </UiText>
          <UiText size="sm" color="foreground-muted">
            Here's what's happening across your agents today.
          </UiText>
        </View>
      </View>
      <HostOfflineNote host={props.host} testID="trustme-dashboard-offline-note" />
      <If when={actionError()}>
        {(message) => (
          <UiText size="sm" color="destructive-text" testID="trustme-dashboard-error">
            {message()}
          </UiText>
        )}
      </If>
      <DashboardSection title="Needs You" testID="trustme-dashboard-needs">
        <If
          when={needs().length > 0}
          else={
            <UiText size="sm" color="foreground-muted" testID="trustme-dashboard-needs-empty">
              {props.host.connected() ? "Nothing needs you right now." : "Unknown while the host is offline."}
            </UiText>
          }
        >
          <View class="flex-row flex-wrap gap-2">
            <Each of={needs()} key={(agent) => agent.directory}>
              {(agent) => <NeedsCard host={props.host} agent={agent()} openable={openable(agent())} onOpen={() => open(agent())} />}
            </Each>
          </View>
        </If>
      </DashboardSection>
      <DashboardSection title="Coming up" testID="trustme-dashboard-coming-up">
        <AutomationContent
          state={automationState}
          online={props.host.connected}
          onRetry={() => void automations.refresh()}
        >
          <AutomationRows kind="coming" rules={upcoming()} />
        </AutomationContent>
      </DashboardSection>
      <DashboardSection title="Today" testID="trustme-dashboard-today">
        <AutomationContent
          state={automationState}
          online={props.host.connected}
          onRetry={() => void automations.refresh()}
        >
          <AutomationRows kind="today" rules={today()} />
        </AutomationContent>
      </DashboardSection>
      <DashboardSection title="Agents" testID="trustme-dashboard-agents">
        <If
          when={agentsStore.data() !== undefined}
          else={
            <If
              when={agentState().phase === "error"}
              else={
                <If
                  when={!props.host.connected()}
                  else={
                    <View class="flex-row items-center gap-2 py-3">
                      <Spinner size={18} />
                      <UiText size="sm" color="foreground-muted">
                        Loading agents…
                      </UiText>
                    </View>
                  }
                >
                  <UiText size="sm" color="foreground-muted" testID="trustme-dashboard-offline">
                    Your host is offline.
                  </UiText>
                </If>
              }
            >
              <View class="flex-row items-center gap-2">
                <UiText size="sm" color="foreground-muted">
                  Could not load agents.
                </UiText>
                <Button size="sm" variant="ghost" hitSlop={touchFloorSlop(32)} testID="trustme-dashboard-agents-retry" onPress={() => void agentsStore.refresh()}>
                  Retry
                </Button>
              </View>
            </If>
          }
        >
          <If
            when={agents().length > 0}
            else={
              <UiText size="sm" color="foreground-muted" testID="trustme-dashboard-agents-empty">
                No agents yet.
              </UiText>
            }
          >
            <View class="flex-row flex-wrap gap-3" testID="trustme-dashboard-agent-grid">
              <Each of={agents()} key={(agent) => agent.directory}>
                {(agent) => <AgentCard host={props.host} agent={agent()} openable={openable(agent())} onOpen={() => open(agent())} />}
              </Each>
            </View>
          </If>
        </If>
      </DashboardSection>
    </>
  );
}

function DashboardSection(props: { title: string; testID: string; children?: JSX.Element }) {
  return (
    <View class="gap-2" testID={props.testID}>
      <UiText size="lg" weight="medium" role="header">
        {props.title}
      </UiText>
      {props.children}
    </View>
  );
}

/** The automations list's loading, error, offline and ready states (shared by Coming up and Today). */
function AutomationContent(props: {
  state: () => ReadState<AutomationInfo[]>;
  online: () => boolean;
  onRetry: () => void;
  children?: JSX.Element;
}) {
  return (
    <If
      when={props.state().data !== undefined}
      else={
        <If
          when={props.state().phase === "error"}
          else={
            <If
              when={!props.online()}
              else={
                <View class="flex-row items-center gap-2 py-2">
                  <Spinner size={16} />
                  <UiText size="sm" color="foreground-muted">
                    Loading automations…
                  </UiText>
                </View>
              }
            >
              <UiText size="sm" color="foreground-muted" testID="trustme-dashboard-automations-offline">
                Your host is offline.
              </UiText>
            </If>
          }
        >
          <View class="flex-row items-center gap-2">
            <UiText size="sm" color="foreground-muted">
              Could not load automations.
            </UiText>
            <Button size="sm" variant="ghost" hitSlop={touchFloorSlop(32)} testID="trustme-dashboard-automations-retry" onPress={() => props.onRetry()}>
              Retry
            </Button>
          </View>
        </If>
      }
    >
      {props.children}
    </If>
  );
}

function AutomationRows(props: { kind: "coming" | "today"; rules: AutomationInfo[] }) {
  const coming = () => props.kind === "coming";
  return (
    <If
      when={props.rules.length > 0}
      else={
        <UiText
          size="sm"
          color="foreground-muted"
          testID={coming() ? "trustme-dashboard-coming-empty" : "trustme-dashboard-today-empty"}
        >
          {coming() ? "No scheduled automations." : "No runs today."}
        </UiText>
      }
    >
      <View class="overflow-hidden rounded-(--radius-container) border border-border bg-surface1">
        <Each of={props.rules} key={(automation) => automation.id}>
          {(automation) => (
            <AutomationRow
              kind={props.kind}
              automation={automation()}
              first={props.rules[0]?.id === automation().id}
            />
          )}
        </Each>
      </View>
    </If>
  );
}

function AutomationRow(props: { kind: "coming" | "today"; automation: AutomationInfo; first: boolean }) {
  const automation = () => props.automation;
  const coming = () => props.kind === "coming";
  const outcome = () => (automation().lastOutcome ? outcomeLabels[automation().lastOutcome!] : "Ran");
  return (
    <View
      class={cx("flex-row items-center gap-3 px-4 py-3", !props.first && "border-t border-border")}
      testID={"trustme-dashboard-" + (coming() ? "coming-" : "run-") + automation().id}
    >
      <Icon name={coming() ? "calendar-clock" : "rotate-ccw-clock"} size={18} color="foreground-muted" />
      <View class="min-w-0 flex-1 gap-0.5">
        <UiText size="base" weight="book" numberOfLines={1}>
          {automation().name}
        </UiText>
        <UiText size="sm" color="foreground-muted" numberOfLines={1}>
          {coming()
            ? describeTrigger(automation().trigger, automation().tz)
            : formatTimeOfDay(automation().lastRunAt!) + " · " + outcome()}
        </UiText>
      </View>
      <If when={coming() && automation().nextDueAt !== undefined}>
        <UiText size="sm" color="foreground-muted" testID={"trustme-dashboard-due-" + automation().id}>
          {dueLabel(automation().nextDueAt!, Date.now())}
        </UiText>
      </If>
    </View>
  );
}

function NeedsCard(props: { host: HostStore; agent: AgentView; openable: boolean; onOpen: () => void }) {
  const bucket = () => agentBucket(props.host, props.agent);
  const label = () => STATUS_PRESENTATION[bucket()].label;
  return (
    <Pressable
      role="button"
      accessibilityLabel={props.agent.name + ", " + label()}
      testID={"trustme-dashboard-needs-" + agentKey(props.agent)}
      highlight="surface1"
      disabled={!props.openable}
      class={cx(
        "flex-row items-center gap-2 rounded-(--radius-container) border border-border bg-surface1 px-3 active:bg-surface2",
        sizingClass("min-h", { touch: 44, pointer: 40 }),
        "disabled:opacity-50",
      )}
      onPress={() => props.onOpen()}
    >
      <AgentIcon agent={props.agent} size={24} />
      <View class="min-w-0 gap-0.5">
        <UiText size="sm" weight="medium" numberOfLines={1}>
          {props.agent.name}
        </UiText>
        <UiText size="xs" color="foreground-muted">
          {label()}
        </UiText>
      </View>
      <StatusIndicator bucket={bucket()} backdrop="surface1" />
    </Pressable>
  );
}

function AgentCard(props: { host: HostStore; agent: AgentView; openable: boolean; onOpen: () => void }) {
  const bucket = () => agentBucket(props.host, props.agent);
  const label = () => STATUS_PRESENTATION[bucket()].label;
  return (
    <Pressable
      role="button"
      accessibilityLabel={props.agent.name + ", " + label()}
      testID={"trustme-dashboard-agent-" + agentKey(props.agent)}
      highlight="surface1"
      disabled={!props.openable}
      class="gap-3 rounded-(--radius-container) border border-border bg-surface1 p-4 active:bg-surface2 disabled:opacity-50"
      style={{ flexGrow: 1, flexBasis: 220, minWidth: 180 }}
      onPress={() => props.onOpen()}
    >
      <View class="flex-row items-center gap-3">
        <AgentIcon agent={props.agent} size={40} />
        <View class="min-w-0 flex-1 gap-1">
          <UiText size="base" weight="medium" numberOfLines={1}>
            {props.agent.name}
          </UiText>
          <View class="flex-row items-center gap-1.5" testID={"trustme-dashboard-agent-status-" + agentKey(props.agent)}>
            <StatusIndicator bucket={bucket()} backdrop="surface1" />
            <UiText size="sm" color="foreground-muted" numberOfLines={1}>
              {label()}
            </UiText>
          </View>
        </View>
      </View>
    </Pressable>
  );
}
