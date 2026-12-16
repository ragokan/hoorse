// The agent icon before the workspace header's title (the title comes from runtime.agentTitle).
import { cleanup, computed, View } from "nsh";
import { WorkspaceHeaderLeadingSlot } from "../../app";
import { useCore, type HostStore } from "../../core";
import { AgentIcon } from "./icon";
import { trustmeAgents } from "./store";

export function AgentHeaderLeading(props: { hostId: string; directory?: string }) {
  const core = useCore();
  const host = computed(() => core.host(props.hostId));
  return (
    <If when={host()}>{(value) => <HeaderLeadingFor host={value()} directory={props.directory} />}</If>
  );
}

function HeaderLeadingFor(props: { host: HostStore; directory?: string }) {
  const store = trustmeAgents(props.host);
  cleanup(store.retain());
  const agent = () => store.find(props.directory);
  return (
    <If when={agent()}>
      {(value) => (
        <View class="items-center justify-center" testID="workspace-header-agent-icon">
          <AgentIcon agent={value()} size={24} />
        </View>
      )}
    </If>
  );
}

export function registerHeaderLeading(): () => void {
  return WorkspaceHeaderLeadingSlot.register(AgentHeaderLeading);
}
