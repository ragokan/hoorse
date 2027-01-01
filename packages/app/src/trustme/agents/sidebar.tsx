// Trustme's sidebar: the brand, Dashboard, Schedules and New helper, the agents this person can see in state groups (each row
// with its face, name, age and one line), and the person at the foot, who opens Settings. Opening an agent asks the
// daemon for its main conversation (`trustme.agent.main`) and navigates to that session.
import { cleanup, computed, signal, View } from "nsh";
import { useCore, type HostStore } from "../../core";
import { MINUTE_MS } from "../../core/time";
import { UiText } from "../../ui";
import { trustmeHost } from "../people/host";
import { trustmePeople } from "../people/store";
import { hostInboxItems } from "../inbox/source";
import { TrustmeFooter, TrustmeTopNav } from "../shell/chrome";
import { loadCollapsed } from "../shell/groups";
import { AgentList } from "../shell/list";
import { setNewAgentOpener } from "../shell/new-agent";
import { openNewAgent } from "./new-agent";
import { trustmeAgents } from "./store";

export function TrustmeSidebar() {
  const core = useCore();
  const host = () => trustmeHost(core);
  // The list follows the host the Core connects, not the one it listed first: Each is keyed by the host id, so a
  // host that connects later (the local one never exists in this build) gets its own store, retain and list.
  const hosts = () => {
    const current = host();
    return current ? [current] : [];
  };
  return (
    <View class="min-h-0 flex-1" testID="trustme-sidebar">
      <If when={hosts().length > 0} else={<NoHost />}>
        <Each of={hosts()} key={(entry) => entry.id}>
          {(entry) => <HostSidebar host={entry()} />}
        </Each>
      </If>
    </View>
  );
}

function NoHost() {
  return (
    <View class="min-h-0 flex-1">
      <TrustmeTopNav waiting={() => 0} />
      <UiText size="base" color="foreground-muted" class="px-4 py-3" testID="trustme-sidebar-no-host">
        No host connected yet.
      </UiText>
      <View class="flex-1" />
      <TrustmeFooter people={() => undefined} />
    </View>
  );
}

function useNow(): () => number {
  const now = signal(Date.now());
  const timer = setInterval(() => now.set(Date.now()), MINUTE_MS);
  cleanup(() => clearInterval(timer));
  return now;
}

function HostSidebar(props: { host: HostStore }) {
  const store = trustmeAgents(props.host);
  cleanup(store.retain());
  const people = trustmePeople(props.host);
  cleanup(people.retain());
  // New agent creates the agent on the host this list shows.
  cleanup(setNewAgentOpener(() => openNewAgent(props.host)));
  void loadCollapsed();
  const now = useNow();
  // What waits on the person: the Dashboard's list, so its badge counts what it shows (the store above keeps the agents live).
  const items = computed(() => hostInboxItems(props.host));
  return (
    <View class="min-h-0 flex-1">
      <TrustmeTopNav waiting={() => items().length} />
      <View class="min-h-0 flex-1" testID="trustme-agent-list">
        <AgentList host={props.host} now={now} peopleList={() => people.data()?.people ?? []} me={() => people.data()?.me} items={items} />
      </View>
      <TrustmeFooter people={people.data} />
    </View>
  );
}
