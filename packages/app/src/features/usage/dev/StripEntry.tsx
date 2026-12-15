// Probe for the Usage strip's Azure read (dev/azure.test.tsx): only the sidebar strip mounts (no probe
// reading every window), the daemon's Azure reads are listed by window, and a button pins the 24h window the
// way the modal card's pin does. Storage "@hoorse:dev/azure-daemon": "reports" has the daemon answer.
// Storage "@hoorse:dev/strip-opencode": "go" has the transport answer an OpenCode Go reading, and
// "@hoorse:dev/strip-opendesign": "quota" an OpenDesign quota, for the strip order test
// (dev/opencode.test.tsx). Both are off by default, so other strips stay as they were.
import { mount, signal, Storage, untracked, View } from "nsh";
import { HoorseApp, SidebarSlot } from "../../../app";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { pinUsageWindow } from "../../../core/ext";
import { extFixture, fixtureOpenCodeLimits, fixtureOpenDesignQuota, withExtFixtures } from "../../../core/ext/fixtures";
import { Button, UiText } from "../../../ui";
import { registerSettingsFeature } from "../../settings";
import { registerUsageFeature, UsageSidebarItem } from "..";
import { updateUsagePreferences } from "../state";

const core = createFixtureCore({ offlineHost: false });
withExtFixtures(core);
const fixture = extFixture(core);
const REPORTS = {
  "24h": { window: "24h" as const, totals: { requests: 979, errors: 17, cost_usd: 49.5927 }, readAt: 1_000 },
  "7d": { window: "7d" as const, totals: { requests: 1955, errors: 0, cost_usd: 210.125 }, readAt: 1_000 },
  "30d": { window: "30d" as const, totals: { requests: 1955, errors: 0, cost_usd: 999 }, readAt: 1_000 },
};

/** The daemon's Azure reads so far, by window. */
const reads = signal<string[]>([]);
// Wrap the fake daemon's answer to list the reads.
const daemon = fixture.daemon;
const original = daemon.getAzureCosts.bind(daemon);
daemon.getAzureCosts = async (window, options) => {
  reads.set([...untracked(reads), window]);
  return original(window, options);
};

registerSettingsFeature();
registerUsageFeature();
SidebarSlot.register(() => (
  <View class="flex-1 justify-end p-2" testID="dev-sidebar">
    <UsageSidebarItem />
  </View>
));

void Promise.all([
  Storage.getItem("@hoorse:dev/azure-daemon").catch(() => null),
  Storage.getItem("@hoorse:dev/strip-opencode").catch(() => null),
  Storage.getItem("@hoorse:dev/strip-opendesign").catch(() => null),
])
  .then(([mode, opencode, opendesign]) => {
    if (mode === "reports") daemon.azureCosts = REPORTS;
    if (opendesign === "quota") daemon.opendesign = { kind: "quota", quota: fixtureOpenDesignQuota() };
    if (opencode === "go") fixtureTransport(core).openCodeUsageLimits = fixtureOpenCodeLimits();
    mount(() => (
      <HoorseApp core={core}>
        <View class="absolute bottom-2 right-2 gap-1 bg-surface1 p-2">
          <UiText testID="reads">{`reads:${reads().join(",")}`}</UiText>
          <Button
            testID="pin-azure-24h"
            onPress={() => updateUsagePreferences((current) => pinUsageWindow({ preferences: current, pin: { sourceId: "azure", windowId: "24h" } }))}
          >
            Pin Azure 24h
          </Button>
        </View>
      </HoorseApp>
    ));
  });
