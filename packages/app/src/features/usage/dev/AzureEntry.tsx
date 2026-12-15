// Probes for the Azure costs over the ext fixture host's daemon (the fake transport's daemon answers
// `azure.costs.get.request`): the Usage strip's Azure source, the Usage modal, the daemon's reads, and a control to
// make the daemon's proxy reads fail. For dev/azure.test.tsx.
// Storage "@hoorse:dev/azure-daemon": "reports" (the daemon answers), "none" (no proxy on the host, the
// default) or "down" (every read fails). The "Daemon can't read the proxy" button makes every later read fail.
import { mount, signal, Storage, untracked, View } from "nsh";
import { HoorseApp, SidebarSlot } from "../../../app";
import { createFixtureCore } from "../../../core/fixtures";
import { extFixture, withExtFixtures } from "../../../core/ext/fixtures";
import { Button, UiText } from "../../../ui";
import { registerSettingsFeature } from "../../settings";
import { openUsageModal, registerUsageFeature, UsageSidebarItem } from "..";
import { useAzureCosts } from "../use-azure-costs";

const core = createFixtureCore({ offlineHost: false });
withExtFixtures(core);
const fixture = extFixture(core);
const REPORTS = {
  "24h": { window: "24h" as const, totals: { requests: 979, errors: 17, cost_usd: 49.5927 }, readAt: 1_000 },
  "7d": { window: "7d" as const, totals: { requests: 1955, errors: 0, cost_usd: 210.125 }, readAt: 1_000 },
};

/** The daemon's Azure reads so far, by window, with the refresh flag. */
const reads = signal<string[]>([]);
const host = () => core.host("local")!;
// Wrap the fake daemon's answer to count the reads.
const daemon = fixture.daemon;
const original = daemon.getAzureCosts.bind(daemon);
daemon.getAzureCosts = async (window, options) => {
  reads.set([...untracked(reads), `${window}:${options?.refresh ? "fresh" : "cached"}`]);
  return original(window, options);
};

registerSettingsFeature();
registerUsageFeature();
SidebarSlot.register(() => (
  <View class="flex-1 justify-end p-2" testID="dev-sidebar">
    <UsageSidebarItem />
  </View>
));

/** The Usage modal's card, outside the modal, so a test reads it without opening the dialog. */
function AzureProbe() {
  const azure = useAzureCosts(host());
  return <UiText testID="azure-states">{azure.states().map((state) => state.phase).join(",")}</UiText>;
}

void Storage.getItem("@hoorse:dev/azure-daemon")
  .catch(() => null)
  .then((mode) => {
    if (mode === "reports") daemon.azureCosts = REPORTS;
    else if (mode === "down") daemon.azureCosts = "down";
    mount(() => (
      <HoorseApp core={core}>
        <AzureProbe />
        <View class="absolute bottom-2 right-2 gap-1 bg-surface1 p-2">
          <UiText testID="reads">{`reads:${reads().length}`}</UiText>
          <Button testID="open-usage" onPress={openUsageModal}>Open usage</Button>
          <Button testID="daemon-down" onPress={() => (daemon.azureCosts = "down")}>Daemon can't read the proxy</Button>
        </View>
      </HoorseApp>
    ));
  });
