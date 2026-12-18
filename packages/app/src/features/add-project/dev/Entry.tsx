// Dev entry for the Add project package: the shell over the fixture Core with the Open project
// screen, the Add project flow (⌘O), the host chooser and New session.
//   nsh build src/features/add-project/dev/Entry.tsx -o .nsh/add-project-out
//   nsh test src/features/add-project/dev/add-project.test.tsx
// Storage options (read at launch):
//   "@hoorse:dev/add-project-route"      "open-project" (default) | "new" | "welcome"
//   "@hoorse:dev/add-project-hosts"      "one" (default: Build box drops offline) | "both" (it stays online) |
//                                        "none" (both offline) | "single" (studio is the only saved host)
//   "@hoorse:dev/add-project-browse"     a folder: Browse is offered and "picks" it
//   "@hoorse:dev/add-project-missing"    a folder `location.get` reports as gone
//   "@hoorse:dev/add-project-inspection" an unlisted New session folder whose first inspection fails
//   "@hoorse:dev/add-project-reconnect"  "connecting" (first search drops to connecting, rejects, then comes back online) |
//                                        "offline" (first search drops to offline and rejects)
//   "@hoorse:dev/add-project-home"       "fail-once" (the first `~` search, the host's home lookup, rejects) |
//                                        "empty" (every search answers nothing, as a loaded host does at its deadline)
//   "@hoorse:dev/add-project-suggestions" a count N: every directory search answers N folders (a long list)
// Every host call is recorded in Storage "@hoorse:dev/add-project-calls" (JSON [{ host, method, path, body }];
// directory searches as method "SUGGEST", folder creation as "CREATE_DIRECTORY"), and the route in
// "@hoorse:dev/add-project-route-now".
import { effect, mount, signal, Storage, View } from "nsh";
import { navigate, HoorseApp, route } from "../../../app";
import type { Core, OpenCodeCall } from "../../../core";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { createFixtureCore, FIXTURE_HOME, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import { configureHostProber, registerHostsFeature } from "../../hosts";
import { registerNewSessionFeature } from "../../new-session";
import { registerSystemFeature } from "../../system";
import { configureAddProjectBrowse, registerAddProjectFeature } from "..";

const ROUTE_KEY = "@hoorse:dev/add-project-route";
const HOSTS_KEY = "@hoorse:dev/add-project-hosts";
const BROWSE_KEY = "@hoorse:dev/add-project-browse";
const MISSING_KEY = "@hoorse:dev/add-project-missing";
const INSPECTION_KEY = "@hoorse:dev/add-project-inspection";
const RECONNECT_KEY = "@hoorse:dev/add-project-reconnect";
const HOME_KEY = "@hoorse:dev/add-project-home";
const CALLS_KEY = "@hoorse:dev/add-project-calls";
const ROUTE_NOW_KEY = "@hoorse:dev/add-project-route-now";
const SUGGESTIONS_KEY = "@hoorse:dev/add-project-suggestions";
const HOME = FIXTURE_HOME;

let reconnectMode: string | null = null;
let reconnectTriggered = false;
let refusedInspection: string | null = null;
let homeLookup: string | null = null;
let suggestionCount = 0;

const log: unknown[] = [];
function record(entry: Record<string, unknown>) {
  log.push(entry);
  void Storage.setItem(CALLS_KEY, JSON.stringify(log.slice(-120)));
}

function recordCalls(core: Core, hostId: string) {
  const transport = fixtureTransport(core, hostId);
  const call = transport.call.bind(transport);
  const createDirectory = transport.createDirectory.bind(transport);
  transport.call = async (input: OpenCodeCall) => {
    if (!(input.method === "GET" && input.path.startsWith("/api/rpc"))) {
      record({ host: hostId, method: input.method, path: input.path, body: input.body });
    }
    if (hostId === "local" && refusedInspection && input.method === "GET" && input.path === "/api/location" && input.query?.["location[directory]"] === refusedInspection) {
      refusedInspection = null;
      return { status: 500, headers: {}, body: { encoding: "json", data: { message: "Fixture inspection failed" } } };
    }
    return call(input);
  };
  const suggest = transport.getDirectorySuggestions.bind(transport);
  transport.getDirectorySuggestions = async (input) => {
    record({ host: hostId, method: "SUGGEST", path: "", body: input });
    if (hostId === "local" && homeLookup === "fail-once" && input.query.trim() === "~") {
      homeLookup = null;
      throw new Error("Transport not connected");
    }
    if (hostId === "local" && homeLookup === "empty") return { directories: [], entries: [], error: null };
    if (hostId === "local" && reconnectMode && !reconnectTriggered) {
      reconnectTriggered = true;
      const link = fixtureLink(core, "local");
      if (reconnectMode === "connecting") {
        link.setStatus("connecting");
        setTimeout(() => link.setStatus("online"), 400);
        throw new Error("Transport not connected");
      }
      if (reconnectMode === "offline") {
        link.setStatus("offline");
        throw new Error("Transport not connected");
      }
    }
    if (hostId === "local" && suggestionCount > 0 && input.query.trim()) {
      const paths = Array.from({ length: suggestionCount }, (_, i) => `${HOME}/Code/project-${String(i + 1).padStart(3, "0")}`);
      return { directories: paths, entries: paths.map((path) => ({ path, kind: "directory" as const })), error: null };
    }
    return suggest(input);
  };
  transport.createDirectory = async (input) => {
    record({ host: hostId, method: "CREATE_DIRECTORY", path: "", body: input });
    return createDirectory(input);
  };
}

const read = (key: string) => Storage.getItem(key).catch(() => null);

registerAddProjectFeature();

// "single" shows studio alone: a view of the fixture Core without Build box (the app mounts before
// Storage answers, so the Core is made at once).
const singleHost = signal(false);
const fixture = createFixtureCore();
withExtFixtures(fixture);
recordCalls(fixture, "local");
recordCalls(fixture, "buildbox");
const core: Core = {
  ...fixture,
  hosts: () => (singleHost() ? fixture.hosts().filter((host) => host.id === "local") : fixture.hosts()),
  host: (id) => (singleHost() && id !== "local" ? undefined : fixture.host(id)),
};
registerNewSessionFeature(core);
registerSystemFeature({ core });

function applyHosts(hosts: string | null) {
  if (hosts === "single") singleHost.set(true);
  if (hosts === "both") {
    // The fixture drops Build box after its first sync; bring it back once.
    const link = fixtureLink(fixture, "buildbox");
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      off();
      link.setStatus("online");
    };
    const off = link.onStatus((status) => {
      if (status === "offline") restore();
    });
    if (link.status() === "offline") restore();
  } else if (hosts === "none") {
    fixtureLink(fixture, "local").setStatus("offline");
  }
}

const ready = signal(false);
void Promise.all([read(ROUTE_KEY), read(HOSTS_KEY), read(BROWSE_KEY), read(MISSING_KEY), read(RECONNECT_KEY), read(INSPECTION_KEY), read(HOME_KEY), read(SUGGESTIONS_KEY)]).then(
  ([target, hosts, browse, missing, reconnect, inspection, home, suggestions]) => {
    applyHosts(hosts);
    suggestionCount = Number(suggestions) || 0;
    reconnectMode = reconnect;
    homeLookup = home;
    refusedInspection = inspection;
    if (browse) configureAddProjectBrowse(async () => browse);
    if (missing) fixtureTransport(fixture).setFolderMissing(missing);
    ready.set(true);
    if (target === "new") navigate({ kind: "new", hostId: "local", folder: inspection ?? undefined }, { replace: true });
    else if (target === "welcome") {
      configureHostProber(async () => ({ serverId: "srv_welcome_fixture", hostname: "Demo", version: "fixture" }));
      registerHostsFeature();
      if (hosts === "none") fixtureLink(fixture, "buildbox").setStatus("offline");
      navigate({ kind: "welcome" }, { replace: true });
    } else navigate({ kind: "open-project" }, { replace: true });
  },
);

function RouteProbe() {
  effect(() => {
    void Storage.setItem(ROUTE_NOW_KEY, JSON.stringify(route()));
  });
  return <View />;
}

mount(() => (
  <HoorseApp core={core}>
    <RouteProbe />
    <If when={!ready()}>
      <View />
    </If>
  </HoorseApp>
));
