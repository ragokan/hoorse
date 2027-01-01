// Settings › Archived agents: the agents the caller owns that are archived. Restore puts one back in the agents list.
// Nobody else's archived agents are listed (the daemon answers for the caller only).
import { cleanup, signal, View } from "nsh";
import { type HostStore, useCore } from "../../core";
import { Alert, Button, SettingsCard, SettingsRow, SettingsSection, toast, UiText } from "../../ui";
import { AgentIcon } from "../agents/icon";
import { trustmeHost } from "../people/host";
import { formatWhen, slugOf } from "./format";
import { trustmeSettings, type TrustmeSettingsStore } from "./store";
import type { ArchivedAgentView } from "@hoorse/protocol/trustme/views";

function ArchivedRow(props: { agent: ArchivedAgentView; store: TrustmeSettingsStore }) {
  const pending = signal(false);
  const error = signal<string | null>(null);
  const name = () => props.agent.name;

  async function restore() {
    pending.set(true);
    error.set(null);
    try {
      await props.store.restore(props.agent.directory);
      toast.show(`${name()} is back`);
    } catch (err) {
      error.set(err instanceof Error ? err.message : "Could not restore the helper.");
      pending.set(false);
    }
  }

  return (
    <View testID={`archived-agent-${slugOf(props.agent.directory)}`}>
      <SettingsRow label={name()} hint={`Archived ${formatWhen(props.agent.archivedAt)}`} testID={`archived-row-${slugOf(props.agent.directory)}`}>
        <View class="flex-row items-center gap-3">
          <AgentIcon agent={props.agent} size={28} />
          <Button variant="outline" size="sm" loading={pending()} disabled={pending()} testID={`archived-restore-${slugOf(props.agent.directory)}`} onPress={() => void restore()}>
            Restore
          </Button>
        </View>
      </SettingsRow>
      <If when={error()}>
        <Alert variant="error" size="sm" description={error() ?? ""} />
      </If>
    </View>
  );
}

function ArchivedList(props: { host: HostStore }) {
  const store = trustmeSettings(props.host);
  cleanup(store.retain());
  const rows = () => store.archived.data();
  return (
    <View class="gap-6" testID="archived-page">
      <SettingsSection title="Archived helpers" testID="archived-section">
        <SettingsCard>
          <If when={rows() !== undefined} else={<UiText size="base" color="foreground-muted" testID="archived-loading">Loading…</UiText>}>
            <If
              when={(rows() ?? []).length > 0}
              else={
                <View class="gap-1 p-3" testID="archived-empty">
                  <UiText weight="semibold">No archived helpers</UiText>
                  <UiText size="base" color="foreground-muted">
                    A helper you archive from its settings shows here. Its chats and files stay.
                  </UiText>
                </View>
              }
            >
              <Each of={rows() ?? []} key={(agent) => agent.directory}>
                {(agent) => <ArchivedRow agent={agent()} store={store} />}
              </Each>
            </If>
          </If>
        </SettingsCard>
      </SettingsSection>
      <If when={store.archived.error()}>
        <Alert variant="error" size="sm" description="Could not load the archived helpers." />
      </If>
    </View>
  );
}

export function ArchivedAgentsPage() {
  const core = useCore();
  const host = () => trustmeHost(core);
  return (
    <If when={host()} else={<UiText color="foreground-muted">Trustme is not connected yet.</UiText>}>
      {(connected) => <ArchivedList host={connected()} />}
    </If>
  );
}