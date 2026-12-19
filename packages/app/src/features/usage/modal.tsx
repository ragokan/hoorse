// The Usage modal: a dialog 640 wide titled "Usage"
// over the current screen, the controls in its title row. The body (gap 12) shows, in the owner's order:
// the Claude pool while the host is connected and has one, the OpenCode Go usage, the
// OpenDesign quota, the OpenKodo quota. With no card shown, the body says "Loading
// usage..." while a read runs, "Unable to load usage" with Try again when every read failed, else
// "No usage data". Its host is the sidebar host (the saved `usage.serverId`, else the first).
import { computed, signal, View } from "nsh";
import { retainWhileAppDataActive } from "../../app";
import { useCore, type HostStore } from "../../core";
import { claudePool } from "../../core/ext";
import { Alert, BookTextProvider, Button, Dialog } from "../../ui";
import { hostLabel } from "../hosts";
import { ClaudePoolCard, showsClaudePool } from "./claude";
import { UsageControls, type UsageHostSelection } from "./controls";
import { OpenDesignSection, useOpenDesignUsage } from "./opendesign";
import { OpenCodeSection, OPENKODO, useOpenCodeUsage } from "./opencode";
import { UsageMessage } from "./parts";
import { closeUsageModal, usageHostSelection, usageModalOpen } from "./state";

/** Mounted once (an overlay); shows while `usageModalOpen()`. */
export function UsageModal() {
  const core = useCore();
  const selection = () => usageHostSelection(core);
  const host = () => selection().host;
  // Changes only when a host comes or goes, so the controls (and an open popover) outlive a preference change.
  const hasHost = computed(() => host() !== null);
  const hostSelection = (): UsageHostSelection | undefined => {
    const current = selection();
    return current.serverId ? { hosts: current.hosts, serverId: current.serverId, onSelect: current.select } : undefined;
  };
  return (
    // The host filter's label gives way at phone widths, so "Usage" stays readable.
    <BookTextProvider>
    <Dialog
      open={usageModalOpen()}
      onClose={closeUsageModal}
      title="Usage"
      actionsYieldToTitle
      maxWidth={640}
      actions={
        hasHost() ? (
          <Each of={host() ? [host()!] : []} key={(entry) => entry.id}>
            {(entry) => <HostUsageControls host={entry()} hostSelection={hostSelection()} />}
          </Each>
        ) : undefined
      }
      testID="usage-modal"
    >
      <View testID="usage-modal-body">
        <If when={host()} else={<UsageMessage text="No connected hosts" />}>
          {(current) => (
            <Each of={[current()]} key={(entry) => entry.id}>
              {(entry) => <HostUsageBody host={entry()} />}
            </Each>
          )}
        </If>
      </View>
    </Dialog>
    </BookTextProvider>
  );
}

function HostUsageControls(props: { host: HostStore; hostSelection?: UsageHostSelection }) {
  // The modal stays mounted after its Close button, so the read follows whether it is shown.
  const openDesign = useOpenDesignUsage(props.host, usageModalOpen);
  const openCode = useOpenCodeUsage(props.host, usageModalOpen);
  const openKodo = useOpenCodeUsage(props.host, usageModalOpen, OPENKODO);
  const busy = signal(false);
  const refreshAll = async () => {
    if (busy()) return;
    busy.set(true);
    await Promise.allSettled([openDesign, openCode, openKodo].map((source) => source.refresh().catch(() => {})));
    busy.set(false);
  };
  return (
    <If when={(props.hostSelection?.hosts.length ?? 0) > 1 || props.host.connected()}>
      <UsageControls
        host={props.host}
        busy={busy()}
        hostSelection={props.hostSelection}
        onRefresh={() => void refreshAll()}
      />
    </If>
  );
}

function HostUsageBody(props: { host: HostStore }) {
  const pool = retainWhileAppDataActive(claudePool(props.host));
  const openCode = useOpenCodeUsage(props.host, usageModalOpen);
  const openDesign = useOpenDesignUsage(props.host, usageModalOpen);
  const openKodo = useOpenCodeUsage(props.host, usageModalOpen, OPENKODO);
  const showsClaude = () => props.host.connected() && showsClaudePool(pool.state());
  const showsOpenCode = () => openCode.state().data?.kind === "go";
  const showsOpenDesign = () => openDesign.state().data?.kind === "quota";
  const showsOpenKodo = () => openKodo.state().data?.kind === "go";
  const showsAny = () => showsClaude() || showsOpenCode() || showsOpenDesign() || showsOpenKodo();
  const readStates = () => [pool.state(), openCode.state(), openDesign.state(), openKodo.state()];
  // Settled means every read answered, not that it answered with data: a source starts
  // `disconnected` before its retain runs, which must count as loading, never as "no data".
  // No reads at all is a host with no sources: settled, with no failure.
  const noSources = () => readStates().length === 0;
  const settled = () => noSources() || readStates().every((state) => state.phase === "ready" || state.phase === "error");
  // A not-configured cc-proxy is a host without a Claude source, not a failed read: showsClaudePool
  // already hides it, and the other sources decide the body. OpenKodo's failures only hide it: the plugin
  // answers null for a failed upstream read, and a 0.1.4 plugin or daemon refuses the method.
  const anyFailed = () =>
    [openCode.state(), openDesign.state()].some((state) => state.phase === "error") ||
    (pool.state().phase === "error" && showsClaudePool(pool.state()));
  const failure = () => {
    for (const state of [openCode.state(), openDesign.state()])
      if (state.phase === "error") return state.error instanceof Error ? state.error.message : "Could not read this host's usage.";
    return "Could not read this host's usage.";
  };
  const retryAll = () => {
    void Promise.allSettled([pool.refresh(), openCode.refresh(), openDesign.refresh(), openKodo.refresh()]);
  };
  const offlineText = () => `Connect to ${hostLabel(props.host).trim() || "this host"} to see usage`;
  return (
    <View class="gap-3" testID={`usage-host-${props.host.id}`}>
      <If when={props.host.connected()} else={<UsageMessage text={offlineText()} />}>
        <If when={showsClaude()}>
          <ClaudePoolCard state={pool.state()} canManage={pool.canManage()} onCheck={(id) => pool.check(id)} />
        </If>
        <OpenCodeSection state={openCode.state} refresh={openCode.refresh} />
        <OpenDesignSection state={openDesign.state} refresh={openDesign.refresh} />
        <OpenCodeSection source={OPENKODO} state={openKodo.state} refresh={openKodo.refresh} />
        <If when={!showsAny() && settled() && anyFailed()}>
          <Alert size="sm" variant="error" title="Unable to load usage" description={failure()} testID="usage-error">
            <Button variant="outline" size="sm" onPress={retryAll} testID="usage-retry">
              Try again
            </Button>
          </Alert>
        </If>
        <If when={!showsAny() && !settled()}>
          <UsageMessage text="Loading usage..." />
        </If>
        <If when={!showsAny() && settled() && !anyFailed()}>
          <UsageMessage text="No usage data" />
        </If>
      </If>
    </View>
  );
}
