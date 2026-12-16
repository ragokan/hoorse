// Probe for the Usage strip alone: only the sidebar strip mounts. Storage "@hoorse:dev/strip-opencode": "go"
// has the transport answer an OpenCode Go reading, and "@hoorse:dev/strip-opendesign": "quota" an OpenDesign
// quota, for the strip order test (dev/opencode.test.tsx). Both are off by default, so other strips stay as they were.
import { mount, Storage, View } from "nsh";
import { HoorseApp, SidebarSlot } from "../../../app";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { extFixture, fixtureOpenCodeLimits, fixtureOpenDesignQuota, withExtFixtures } from "../../../core/ext/fixtures";
import { registerSettingsFeature } from "../../settings";
import { registerUsageFeature, UsageSidebarItem } from "..";

const core = createFixtureCore({ offlineHost: false });
withExtFixtures(core);
const fixture = extFixture(core);
const daemon = fixture.daemon;

registerSettingsFeature();
registerUsageFeature();
SidebarSlot.register(() => (
  <View class="flex-1 justify-end p-2" testID="dev-sidebar">
    <UsageSidebarItem />
  </View>
));

void Promise.all([
  Storage.getItem("@hoorse:dev/strip-opencode").catch(() => null),
  Storage.getItem("@hoorse:dev/strip-opendesign").catch(() => null),
])
  .then(([opencode, opendesign]) => {
    if (opendesign === "quota") daemon.opendesign = { kind: "quota", quota: fixtureOpenDesignQuota() };
    if (opencode === "go") fixtureTransport(core).openCodeUsageLimits = fixtureOpenCodeLimits();
    mount(() => (
      <HoorseApp core={core} />
    ));
  });
