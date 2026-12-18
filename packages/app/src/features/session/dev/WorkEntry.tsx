// Dev entry for the Work card shell: the fixture Core with the Work fixtures seeded (the card
// session's pending permission swapped for as many as it has needs, so the badge reads 2 like the mockups), every
// feature registered, opened on the session named by storage "@hoorse:dev/work-route"
// (default: WORK_IDS.card; fixtureIds.idle is the no-content case; WORK_SUBAGENT_ROUTE opens the card's
// subagent with its parent archived, which keeps it the main session instead of a tab of its parent;
// WORK_SUBAGENT_INPUT_ROUTE opens the card whose subagent has a pending permission and human question).
// Storage "@hoorse:dev/work-tasks" ("open" | "done") gives the
// card session a task list and seeds WORK_IDS.tasks (a task list and nothing else).
import { host as appHost, mount, platform, Storage } from "nsh";
import { HoorseApp, navigate, type Route } from "../../../app";
import { createFixtureCore, fixtureTransport, seedWorkFixture, WORK_IDS } from "../../../core/fixtures";
import { until } from "../../../core/fixtures/test-helpers";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { type AppearanceSettings, updateAppearance } from "../../../ui/appearance";
import { registerFeatures } from "../..";

export const WORK_ROUTE_KEY = "@hoorse:dev/work-route";
/** The card session's count of needs (default: the sample's two), for the badge frames. */
export const WORK_NEEDS_KEY = "@hoorse:dev/work-needs";
/** The card session's count of pending permissions, the needs that badge the Work button (a needs_user item does not). Default: as many as its needs. */
export const WORK_BLOCKING_KEY = "@hoorse:dev/work-blocking";
/** "open" or "done": the card session gets a task list, and WORK_IDS.tasks (tasks and nothing else) is seeded (seedWorkFixture's 'tasks'). */
export const WORK_TASKS_KEY = "@hoorse:dev/work-tasks";
export const WORK_SUBAGENT_ROUTE = "subagent";
export const WORK_SUBAGENT_INPUT_ROUTE = "card-subagent-input";

// The platform it runs on, for work-shell.screens.test.tsx (a test cannot read it).
void Storage.setItem("harness.platform", platform.os);

// A test changes appearance as Settings does (`updateAppearance`, applied at once and saved):
// `app.host.send("dev.session-appearance", { workWidth: "plus40" })`.
appHost.on("dev.session-appearance", (payload) => {
  if (payload && typeof payload === "object") updateAppearance(payload as Partial<AppearanceSettings>);
});

void (async () => {
  const core = createFixtureCore({ offlineHost: false });
  withExtFixtures(core);
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  const fake = fixtureTransport(core);
  const stored = (await Storage.getItem(WORK_ROUTE_KEY).catch(() => null)) || WORK_IDS.card;
  const subagent = stored === WORK_SUBAGENT_ROUTE;
  const subagentInput = stored === WORK_SUBAGENT_INPUT_ROUTE;
  const raw = subagent ? WORK_IDS.child : subagentInput ? WORK_IDS.card : stored;
  const needs = Number(await Storage.getItem(WORK_NEEDS_KEY).catch(() => null)) || undefined;
  const tasks = await Storage.getItem(WORK_TASKS_KEY).catch(() => null);
  seedWorkFixture(fake, Date.now(), { many: raw === WORK_IDS.many, clip: raw === WORK_IDS.clip, subagent: subagentInput, needs, ...(tasks === "open" || tasks === "done" ? { tasks } : {}) });
  if (subagent) {
    const parent = fake.sessions.get(WORK_IDS.card)!;
    fake.sessions.set(parent.id, { ...parent, time: { ...parent.time, archived: Date.now() } });
  }
  // The visual spec's sample session has two needs (its own) and the counts read 2 like the mockups: a needs_user item
  // is Attention and counts for nothing, so the fixture permission gives way to as many pending permissions.
  const blocking = Number((await Storage.getItem(WORK_BLOCKING_KEY).catch(() => null)) ?? needs ?? 2);
  fake.permissions = [
    ...fake.permissions.filter((permission) => permission.id !== "per_fx_work_edit"),
    ...Array.from({ length: blocking }, (_, index) => ({
      id: `per_fx_work_blocking_${index}`,
      sessionID: WORK_IDS.card,
      action: "shell",
      resources: [`bun run test:${index + 1}`],
      metadata: { command: `bun run test:${index + 1}` },
    })),
  ];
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
