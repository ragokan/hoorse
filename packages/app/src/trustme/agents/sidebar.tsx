// Trustme's sidebar: the brand, Dashboard and New agent, the agents this person can see in state groups (each row with
// its picture, last message, age and state), and the footer with the person and Settings. Opening an agent asks the
// daemon for its main conversation (`trustme.agent.main`) and navigates to that session.
import { cleanup, computed, signal, View } from "nsh";
import { useCore, type HostStore } from "../../core";
import { UiText } from "../../ui";
import { trustmeHost } from "../people/host";
import { personById, trustmePeople } from "../people/store";
import { TrustmeFooter, TrustmeTopNav } from "../shell/chrome";
import { loadCollapsed } from "../shell/groups";
import { AgentList } from "../shell/list";
import { agentNeedsCount } from "./status";
import { trustmeAgents } from "./store";

const MINUTE_MS = 60_000;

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
      <TrustmeTopNav needsYou={() => 0} />
      <UiText size="sm" color="foreground-muted" class="px-4 py-3" testID="trustme-sidebar-no-host">
        No host connected yet.
      </UiText>
      <View class="flex-1" />
      <TrustmeFooter me={() => undefined} />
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
  void loadCollapsed();
  const now = useNow();
  const agents = () => store.data() ?? [];
  const needsYou = computed(() => agents().reduce((sum, agent) => sum + agentNeedsCount(props.host, agent), 0));
  const me = () => personById(people.data(), people.data()?.me);
  return (
    <View class="min-h-0 flex-1">
      <TrustmeTopNav needsYou={needsYou} />
      <View class="min-h-0 flex-1" testID="trustme-agent-list">
        <AgentList host={props.host} now={now} peopleList={() => people.data()?.people ?? []} />
      </View>
      <TrustmeFooter me={me} />
    </View>
  );
}
