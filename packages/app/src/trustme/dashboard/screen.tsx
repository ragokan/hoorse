// The Trustme Dashboard: the home page (greeting, Inbox, the agents' Cards, Schedules and Today, the agents grid) and the full Inbox and
// Schedules views its cards open. Every list is the caller's: the daemon lists only the agents they can see.
import { cleanup, View } from "nsh";
import { MenuHeader, type ScreenProps } from "../../app";
import { useCore, type HostStore } from "../../core";
import { HostOfflineNote } from "../../features/hosts/offline-note";
import { hostAutomations, type AutomationInfo } from "../../core/ext";
import { ScrollArea, UiText } from "../../ui";
import { InboxCard } from "../inbox/card";
import { InboxScreen } from "../inbox/screen";
import { hostInboxItems } from "../inbox/source";
import { PersonAvatar } from "../people/avatar";
import { trustmeHost } from "../people/host";
import { trustmePeople } from "../people/store";
import { schedulesFor, todayRuns } from "../schedules/model";
import { SchedulesScreen } from "../schedules/screen";
import { AgentGrid } from "./agents-grid";
import { CardsSection } from "./cards/section";
import type { AgentView } from "../agents/types";
import { DashCard } from "./card";
import { trustmeAgents, type TrustmeAgentsStore } from "../agents/store";
import { SchedulesCard } from "./schedules-card";
import { TodayCard } from "./today-card";
import { dashboardView, takeRequestedView } from "./view";

export function DashboardScreen(_props: ScreenProps<"dashboard">) {
  const core = useCore();
  const host = () => trustmeHost(core);
  // A freshly opened Dashboard shows the view its opener asked for (openInbox, openSchedules), else the home page.
  dashboardView.set(takeRequestedView());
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
  const automations = hostAutomations(props.host).list();
  cleanup(automations.retain());
  const peopleStore = trustmePeople(props.host);
  cleanup(peopleStore.retain());
  const agents = () => agentsStore.data() ?? [];
  const schedules = () => {
    const list = automations.data();
    return list === undefined ? undefined : schedulesFor(list, agents());
  };
  const runs = () => {
    const list = automations.data();
    return list === undefined ? undefined : todayRuns(list, agents(), Date.now());
  };
  return (
    <>
      <If when={dashboardView() === "inbox"}>
        <InboxScreen host={props.host} items={() => hostInboxItems(props.host)} />
      </If>
      <If when={dashboardView() === "schedules"}>
        <SchedulesScreen host={props.host} agents={agents} />
      </If>
      <If when={dashboardView() === "home"}>
        <HomePage
          host={props.host}
          agents={agents}
          schedules={schedules}
          runs={runs}
          people={peopleStore}
          agentsStore={agentsStore}
        />
      </If>
    </>
  );
}

function HomePage(props: {
  host: HostStore;
  agents: () => AgentView[];
  schedules: () => AutomationInfo[] | undefined;
  runs: () => AutomationInfo[] | undefined;
  people: ReturnType<typeof trustmePeople>;
  agentsStore: TrustmeAgentsStore;
}) {
  const me = () => {
    const payload = props.people.data();
    return payload ? payload.people.find((person) => person.id === payload.me) : undefined;
  };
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
      <InboxCard host={props.host} items={() => hostInboxItems(props.host)} />
      <CardsSection host={props.host} agents={props.agents} />
      <View class="flex-row flex-wrap items-stretch gap-4" testID="trustme-dashboard-columns">
        <View class="min-w-0" style={{ flexGrow: 1, flexBasis: 320 }}>
          <SchedulesCard host={props.host} schedules={props.schedules} agents={props.agents} />
        </View>
        <View class="min-w-0" style={{ flexGrow: 1, flexBasis: 320 }}>
          <TodayCard host={props.host} runs={props.runs} agents={props.agents} />
        </View>
      </View>
      <DashCard title="Agents" testID="trustme-dashboard-agents">
        <View class="px-4">
          <AgentGrid host={props.host} store={props.agentsStore} />
        </View>
      </DashCard>
    </>
  );
}
