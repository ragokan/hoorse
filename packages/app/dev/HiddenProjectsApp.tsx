// FixtureApp with the "Hide these from Hoorse" picker: the real projects beside the throwaway folders agents
// leave behind (src/core/fixtures/throwaway-projects.ts). Storage "@hoorse:dev/hidden-projects" is
// "before" (nothing marked), "after" (the plugin's throwaway mark) or "after:<id>,<id>" (and those ids hidden);
// "@hoorse:dev/hidden-projects-route" is the route to open (a Settings route is never restored, so it is
// navigated to once the app has started).
// The frames: src/features/new-session/hidden-projects.screens.test.tsx.
import { effect, mount, Storage, untracked } from "nsh";
import { HoorseApp, navigate, route, type Route } from "../src/app";
import { createFixtureCore } from "../src/core/fixtures";
import { addThrowawayProjects } from "../src/core/fixtures/throwaway-projects";
import { withExtFixtures } from "../src/core/ext/fixtures";
import { registerFeatures } from "../src/features";

const MODE_KEY = "@hoorse:dev/hidden-projects";
const ROUTE_KEY = "@hoorse:dev/hidden-projects-route";

const core = createFixtureCore();
withExtFixtures(core);
registerFeatures(core);

void Storage.getItem(MODE_KEY).then((mode) => {
  if (!mode) return;
  const [kind, ids] = mode.split(":");
  return addThrowawayProjects(core, { marked: kind === "after", hidden: ids ? ids.split(",") : undefined });
});

function DevRouter(props: { target: Route }) {
  let done = false;
  effect(() => {
    if (done || route().kind === "startup") return;
    done = true;
    untracked(() => navigate(props.target));
  });
  return null;
}

void Storage.getItem(ROUTE_KEY).then((raw) => {
  const target = raw ? (JSON.parse(raw) as Route) : null;
  mount(() => <HoorseApp core={core}>{target ? <DevRouter target={target} /> : null}</HoorseApp>);
});
