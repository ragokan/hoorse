// Dev entry for Trustme's Settings (Profile, Providers & Google, Archived agents, and the Trustme list) over the fixture
// Core and a fake daemon. Test runs resolve #trustme to off.ts, so this entry registers the Trustme runtime directly (as
// index.ts does in a Trustme build).
// Storage "@hoorse:dev/trustme-settings-route": the settings route to open once the app starts, as JSON
//   ({ "kind": "settings", "page": "profile" }; page "" is the compact list).
// Storage "@hoorse:dev/trustme-settings-scenario": "default" (Alex: a Google account, one archived agent of their own),
//   "robin" (Robin: no Google account, no archived agents of their own).
// Storage "@hoorse:dev/trustme-settings-calls": the daemon calls made, as JSON. A provider key is never recorded.
import { effect, mount, platform, Storage, untracked } from "nsh";
import { HoorseApp, navigate, route, type Route } from "../../../app";
import { FOLDERS, createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { registerFeatures } from "../../../features";
import { registerTrustme } from "../../agents/runtime";
import { registerTrustmeConnect } from "../../connect/register";
import { fakeSettingsDaemon } from "./daemon";

export const ROUTE_KEY = "@hoorse:dev/trustme-settings-route";
export const SCENARIO_KEY = "@hoorse:dev/trustme-settings-scenario";
export const CALLS_KEY = "@hoorse:dev/trustme-settings-calls";

/** Opens the target route once the app has started (as features/settings/dev/Entry.tsx does). */
function DevRouter(props: { target: Route }) {
  let done = false;
  effect(() => {
    if (done || route().kind === "startup") return;
    done = true;
    untracked(() => navigate(props.target));
  });
  return null;
}

function start(scenario: string, target: Route): void {
  // The real target this run uses ("web", "macos", ...), for the frame harnesses.
  void Storage.setItem("harness.platform", platform.os);
  const core = createFixtureCore();
  const transport = fixtureTransport(core);
  const daemon = fakeSettingsDaemon(scenario === "robin" ? "robin" : "alex", {
    archivedDirectory: FOLDERS.notes,
    usedBy: [
      { directory: FOLDERS.aurora, name: "Aurora Helper", gmail: true, calendar: false },
      { directory: FOLDERS.lab, name: "Signal Lab", gmail: false, calendar: true },
    ],
  });
  transport.addRpcHandler(async (method, input) => {
    const payload = await daemon.handle(method, input);
    if (payload === undefined) return undefined;
    await Storage.setItem(CALLS_KEY, JSON.stringify(daemon.calls));
    return { output: { payload } };
  });
  registerFeatures(core);
  registerTrustme(core);
  // Settings → Devices, as index.ts registers it in a Trustme build.
  registerTrustmeConnect(core, "trustme");
  mount(() => (
    <HoorseApp core={core}>
      <DevRouter target={target} />
    </HoorseApp>
  ));
}

void Promise.all([Storage.getItem(SCENARIO_KEY), Storage.getItem(ROUTE_KEY)])
  .catch(() => [null, null] as const)
  .then(([scenario, target]) => start(scenario ?? "default", target ? (JSON.parse(target) as Route) : { kind: "settings", page: "profile" }));