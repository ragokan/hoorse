// Dev entry for the phone side-panel sheet's frames: the Work fixture with the session named by storage
// "@hoorse:dev/sheet-route" (default the Work card's: the Work tab; the idle session's folder has files for Files)
// and "sheet.git" to make that session's repository clean.
import { host, mount, platform, Storage } from "nsh";
import { HoorseApp, navigate } from "../../../app";
import { createFixtureCore, fixtureIds, fixtureTransport, FOLDERS, seedWorkFixture, WORK_IDS } from "../../../core/fixtures";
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
  const DIRECTORY = sessionId === WORK_IDS.card || sessionId === WORK_IDS.long ? "/Users/demo/code/rendair" : FOLDERS.aurora;
  seedWorkFixture(fake, Date.now(), { long: true });
  fake.permissions = fake.permissions.filter((permission) => permission.id !== "per_fx_work_edit");
  await local.sync();
  host.on<{ clean: boolean }>("sheet.git", (data) => {
    if (data.clean) fake.git.repo(DIRECTORY).working = [];
    fake.emit("filesystem.changed", {}, { location: { directory: DIRECTORY } });
  });
  registerFeatures(core);
  mount(() => <HoorseApp core={core} />);
  navigate({ kind: "session", hostId: "local", sessionId }, { replace: true });
})();
