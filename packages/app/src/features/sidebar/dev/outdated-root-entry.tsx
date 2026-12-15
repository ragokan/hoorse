// Harness for the daemon-outdated callout's last-session selection at the app root: the full
// HoorseApp over a Core whose local daemon is current and whose remote host ("Lab", id "remote")
// is outdated, with a live child session of a second remote session, and probes to open Settings,
// archive the remembered child, and remove the remote host while the app stays mounted. The hosts
// list is a signal the probe owns, so removal is a registry-shaped change coreFromStores (a fixed
// list) cannot make. For outdated-selection.test.tsx alongside this file.
import { mount, signal, View } from "nsh";
import { navigate, HoorseApp } from "../../../app";
import type { Core } from "../../../core";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { Button } from "../../../ui";
import { registerAddProjectFeature } from "../../add-project";
import { registerUsageFeature } from "../../usage";
import { registerSidebarFeature } from "../register";
import { outdatedRemoteCore } from "./outdated-remote";

const REMOTE_A = "ses_fx_remote_a";

const base = outdatedRemoteCore("child-live");
const liveHosts = signal(base.hosts());

function removeRemote(): void {
  const remote = liveHosts().find((host) => host.id === "remote");
  liveHosts.set(liveHosts().filter((host) => host.id !== "remote"));
  remote?.dispose();
}

const core: Core = {
  registry: base.registry,
  hosts: () => liveHosts(),
  host: (id) => liveHosts().find((host) => host.id === id),
  sidebar: base.sidebar,
  fixture: true,
  setAppState: (state) => base.setAppState(state),
  dispose: () => {
    for (const host of liveHosts()) host.dispose();
    liveHosts.set([]);
  },
};

withExtFixtures(core);
registerSidebarFeature();
registerAddProjectFeature();
registerUsageFeature();

function Probe() {
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2" testID="outdated-root-probe">
      <Button testID="root-open-settings" onPress={() => navigate({ kind: "settings", page: "hosts" })}>
        Open settings
      </Button>
      <Button
        testID="root-archive-remembered"
        onPress={() => {
          const host = core.host("remote");
          if (host) void host.archiveBranch(REMOTE_A, () => true).catch(() => {});
        }}
      >
        Archive remembered
      </Button>
      <Button testID="root-remove-remote" onPress={() => removeRemote()}>
        Remove remote
      </Button>
    </View>
  );
}

mount(() => (
  <HoorseApp core={core}>
    <Probe />
  </HoorseApp>
));
