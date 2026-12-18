// Dev entry for the phone side-panel sheet's frames: the Work fixture with the session named by storage
// "@hoorse:dev/sheet-route" (default the Work card's: the Work tab).
import { mount, platform, Storage } from "nsh";
import { HoorseApp, navigate } from "../../../app";
import { createFixtureCore, fixtureTransport, seedWorkFixture, WORK_IDS } from "../../../core/fixtures";
import { until } from "../../../core/fixtures/test-helpers";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../..";

export const SHEET_ROUTE_KEY = "@hoorse:dev/sheet-route";

void Storage.setItem("harness.platform", platform.os);

void (async () => {
  const core = createFixtureCore({ offlineHost: false });
  withExtFixtures(core);
  const local = core.host("local")!;
  await until(() => local.phase() === "ready", "the fixture host");
  const fake = fixtureTransport(core);
  const sessionId = (await Storage.getItem(SHEET_ROUTE_KEY).catch(() => null)) || WORK_IDS.card;
  seedWorkFixture(fake, Date.now(), { long: true });
  fake.permissions = fake.permissions.filter((permission) => permission.id !== "per_fx_work_edit");
  await local.sync();
  registerFeatures(core);
  mount(() => <HoorseApp core={core} />);
  navigate({ kind: "session", hostId: "local", sessionId }, { replace: true });
})();
