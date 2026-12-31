// The Trustme Dashboard: the day, who needs what in a sentence, the requests to answer, and beside them the agents' cards,
// what is coming up and what ran today; one column where there is no room for two. The Schedules view shares its route.
// Every list is the caller's: the daemon lists only the agents they can see.
import { cleanup, computed, View, windowSize } from "nsh";
import { isCompact, MenuHeader, type ScreenProps } from "../../app";
import { useCore, type HostStore } from "../../core";
import { HostOfflineNote } from "../../features/hosts/offline-note";
import { hostAutomations } from "../../core/ext";
import { Button, ScrollArea, Spinner, touchFloorSlop, UiText } from "../../ui";
import { trustmeAgents } from "../agents/store";
import { WaitingItem } from "../inbox/items";
import type { InboxItem } from "../inbox/model";
import { hostInboxItems } from "../inbox/source";
import { trustmeHost } from "../people/host";
import { trustmePeople } from "../people/store";
import { dayWords } from "../requests/content";
import { listed } from "../requests/words";
import { SchedulesScreen } from "../schedules/screen";
import { Quiet } from "./card";
import { CardsSection } from "./cards/section";
import { ComingUp, RanToday } from "./runs";
import { dashboardView, takeRequestedView } from "./view";

/** The window width under which the two columns stack: the mockup's, sidebar included. */
const TWO_COLUMNS = 1120;

export function DashboardScreen(_props: ScreenProps<"dashboard">) {
  const core = useCore();
  const host = () => trustmeHost(core);
  // A freshly opened Dashboard shows the view its opener asked for (showDashboardView), else the home page.
  dashboardView.set(takeRequestedView());
  return (
    <View class="min-h-0 flex-1 bg-surface0" testID="trustme-dashboard">
      <MenuHeader title={isCompact() ? (dashboardView() === "schedules" ? "Schedules" : "Dashboard") : ""} titleTestID="trustme-dashboard-title" borderless />
      <ScrollArea class="min-h-0 flex-1" testID="trustme-dashboard-scroll" contentClass="px-3.5 pb-10 pt-3 md:px-9 md:pt-2">
        <If when={host()} else={<Quiet testID="trustme-dashboard-no-host">No host connected yet.</Quiet>}>
          {(value) => <DashboardBody host={value()} />}
        </If>
      </ScrollArea>
    </View>
  );
}

/** "Post and House need an answer from you. Kitchen has something to read.": each helper once in each sentence. */
export function summary(items: readonly InboxItem[]): string {
  const names = (notice: boolean) => [...new Set(items.filter((item) => (item.kind === "notice") === notice).map((item) => item.agent.name))];
  const asking = names(false);
  const ready = names(true);
  const parts = [
    asking.length && listed(asking) + (asking.length > 1 ? " need" : " needs") + " an answer from you.",
    ready.length && listed(ready) + (ready.length > 1 ? " have" : " has") + " something to read.",
  ].filter((part): part is string => !!part);
  return parts.join(" ") || "Nobody is waiting for you.";
}

function DashboardBody(props: { host: HostStore }) {
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const automations = hostAutomations(props.host).list();
  cleanup(automations.retain());
  cleanup(trustmePeople(props.host).retain());
  const items = computed(() => hostInboxItems(props.host));
  const list = () => agents.data() ?? [];
  const wide = () => windowSize().width > TWO_COLUMNS;
  const says = () => (props.host.connected() || items().length ? summary(items()) : "Your host is away, so nobody can tell who needs you.");
  return (
    <If when={dashboardView() === "home"} else={<SchedulesScreen host={props.host} agents={list} />}>
      <View class="w-full max-w-[1180px] gap-6" testID="trustme-dashboard-home">
        <View class="gap-1">
          <UiText size="4xl" leading="4xl" weight="semibold" role="header" testID="trustme-dashboard-date">
            {dayWords(new Date())}
          </UiText>
          <If when={agents.data() !== undefined} else={<AgentsWaiting host={props.host} />}>
            <UiText size="lg" leading="lg" color="foreground-muted" testID="trustme-dashboard-summary">
              {list().length ? says() : "No helpers yet. Make one with New helper in the sidebar."}
            </UiText>
          </If>
        </View>
        <HostOfflineNote host={props.host} testID="trustme-dashboard-offline-note" />
        <View class={wide() ? "flex-row items-start gap-9" : "gap-8"} testID="trustme-dashboard-columns">
          <If when={items().length > 0}>
            <View class="min-w-0 gap-6" style={wide() ? { flexGrow: 1.12, flexBasis: 0 } : undefined} testID="trustme-dashboard-waiting">
              <Each of={items()} key={(item) => item.key}>
                {(item) => <WaitingItem host={props.host} item={item()} />}
              </Each>
            </View>
          </If>
          <View class="min-w-0 gap-7" style={wide() ? { flexGrow: 1, flexBasis: 0 } : undefined}>
            <CardsSection host={props.host} agents={list} />
            <ComingUp host={props.host} automations={automations.data} agents={list} />
            <RanToday host={props.host} automations={automations.data} agents={list} />
          </View>
        </View>
      </View>
    </If>
  );
}

/** The agents are not known yet: being read, away with the host, or the read failed. */
function AgentsWaiting(props: { host: HostStore }) {
  const store = trustmeAgents(props.host);
  return (
    <If
      when={store.state().phase === "error"}
      else={
        <If when={props.host.connected()} else={<Quiet testID="trustme-dashboard-offline">Your host is away.</Quiet>}>
          <View class="flex-row items-center gap-2">
            <Spinner size={18} />
            <Quiet>Loading your helpers…</Quiet>
          </View>
        </If>
      }
    >
      <View class="flex-row items-center gap-2">
        <Quiet>Could not load your helpers.</Quiet>
        <Button size="sm" variant="ghost" hitSlop={touchFloorSlop(32)} testID="trustme-dashboard-agents-retry" onPress={() => void store.refresh()}>
          Retry
        </Button>
      </View>
    </If>
  );
}