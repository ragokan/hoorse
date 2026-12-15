// Probes for the sidebar's Usage line reading only while the sidebar shows (useRetainedRead,
// app/layout/retained-panel.tsx) over the ext fixtures: the line in the
// sidebar, the Claude pool reads, and controls for the sidebar and the Claude pool.
// Storage "@hoorse:dev/retained-pool": "down" starts with cc-proxy unavailable. For retained-read.test.tsx.
import { mount, signal, Storage, Text, untracked, View } from "nsh";
import { HoorseApp, SidebarSlot, toggleSidebar } from "../../../app";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { extFixture, withExtFixtures } from "../../../core/ext/fixtures";
import { Button } from "../../../ui";
import { registerUsageFeature, UsageSidebarItem } from "..";

const DOWN = { code: "unavailable", message: "cc-proxy is unavailable on this host" };
const core = createFixtureCore({ offlineHost: false });
withExtFixtures(core);
const fixture = extFixture(core);
const reads = signal({ quota: 0 });
fixtureTransport(core).addRoute((call) => {
  const method = call.method === "POST" ? call.path.split("/").pop() : undefined;
  if (method === "ccproxy.quota.get") reads.set({ quota: untracked(reads).quota + 1 });
  return undefined;
});

registerUsageFeature();
SidebarSlot.register(() => (
  <View class="flex-1 justify-end p-2" testID="dev-sidebar">
    <UsageSidebarItem />
  </View>
));

void Storage.getItem("@hoorse:dev/retained-pool")
  .catch(() => null)
  .then((pool) => {
    if (pool === "down") fixture.daemon.quotaError = DOWN;
    mount(() => (
      <HoorseApp core={core}>
        <View class="absolute bottom-2 right-2 gap-1 bg-surface1 p-2">
          <Text testID="reads">{`quota:${reads().quota}`}</Text>
          <Button testID="toggle" onPress={toggleSidebar}>Toggle sidebar</Button>
          <Button testID="pool-event" onPress={() => fixture.emitCcProxy()}>Pool event</Button>
        </View>
      </HoorseApp>
    ));
  });