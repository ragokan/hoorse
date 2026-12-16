// Dev entry for the Work card shell: the fixture Core with the Work fixtures seeded (the card
// session's pending permission dropped so the sample shows two needs like the mockups), every
// feature registered, opened on the session named by storage "@hoorse:dev/work-route"
// (default: WORK_IDS.card; fixtureIds.idle is the no-content case).
import { mount, platform, Storage } from "nsh";
import { HoorseApp, navigate, type Route } from "../../../app";
import { createFixtureCore, fixtureTransport, seedWorkFixture, WORK_IDS } from "../../../core/fixtures";
import { until } from "../../../core/fixtures/test-helpers";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../..";

export const WORK_ROUTE_KEY = "@hoorse:dev/work-route";

// The platform it runs on, for work-shell.screens.test.tsx (a test cannot read it).
void Storage.setItem("harness.platform", platform.os);

void (async () => {
  const core = createFixtureCore({ offlineHost: false });
  withExtFixtures(core);
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  const fake = fixtureTransport(core);
  const raw = (await Storage.getItem(WORK_ROUTE_KEY).catch(() => null)) || WORK_IDS.card;
  seedWorkFixture(fake, Date.now(), { many: raw === WORK_IDS.many });
  // The visual spec's sample session has two needs (its own and the subagent's): drop the fixture
  // permission so the counts read 2 like the mockups.
  fake.permissions = fake.permissions.filter((permission) => permission.id !== "per_fx_work_edit");
  await host.sync();
  // The mockups' sample has working gh statuses (link statuses, no signed-out footer).
  const cardState = fake.workStates.get(WORK_IDS.card);
  if (cardState) fake.workStates.set(WORK_IDS.card, { ...cardState, gh: "ok" });
  registerFeatures(core);
  mount(() => <HoorseApp core={core} />);
  const route: Route = raw.startsWith("folder:")
    ? { kind: "folder", hostId: "local", folder: raw.slice("folder:".length) }
    : { kind: "session", hostId: "local", sessionId: raw };
  navigate(route, { replace: true });
})();
