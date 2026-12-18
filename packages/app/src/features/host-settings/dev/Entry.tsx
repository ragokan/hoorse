// Dev entry for the host settings pages: the shell over a fixture Core with the ext fixtures (OpenCode
// version, daemon status, config, catalogs, MCP, projects and problem logs answered in memory; nothing
// reaches a daemon), and the settings, hosts and host settings features installed.
//   nsh build src/features/host-settings/dev/Entry.tsx -o .nsh/host-settings-out
//   nsh test src/features/host-settings/dev/host-settings.test.tsx
// Storage "@hoorse:dev/host-settings-route": the route to open once started (default Settings › Saved hosts › the local host).
// Storage "@hoorse:dev/host-settings-service": "version-error" makes the local OpenCode report an older version.
// Storage "@hoorse:dev/host-settings-clients": "list" makes every host list FIXTURE_CLIENTS on Devices (default:
// the fixture hosts' connections lack daemon.read, so Devices says they can't list clients).
// Storage "@hoorse:dev/host-settings-logs": "many" adds 300 problems to the local daemon's log (a long log drawn at its top).
// Storage "@hoorse:dev/host-settings-catalog": "many" adds 300 projects and 300 models to the fixture host.
import { effect, host, mount, Storage, untracked } from "nsh";
import { navigate, HoorseApp, route, type Route } from "../../../app";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { extFixture, withExtFixtures } from "../../../core/ext/fixtures";
import { registerHostsFeature } from "../../hosts";
import { registerSettingsFeature } from "../../settings";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import { OWNER_PERMISSIONS } from "@hoorse/protocol/daemon-permissions";
import { registerHostSettingsFeature } from "..";
import { projectColourCore } from "../../project-colour/dev/fixture";

export const ROUTE_KEY = "@hoorse:dev/host-settings-route";
export const SERVICE_KEY = "@hoorse:dev/host-settings-service";
export const CLIENTS_KEY = "@hoorse:dev/host-settings-clients";
export const LOGS_KEY = "@hoorse:dev/host-settings-logs";
export const CATALOG_KEY = "@hoorse:dev/host-settings-catalog";
/** "two-hosts": the project-colour fixture (two online hosts and a Rendair project in two directories). */
export const PROJECT_COLOUR_KEY = "@hoorse:dev/host-settings-project-colour";

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;
const client = (id: string, fields: Partial<ConnectedClient>): ConnectedClient => ({
  id,
  current: false,
  name: null,
  platform: null,
  osVersion: null,
  clientType: "browser",
  appVersion: "0.8.17",
  route: "local",
  encrypted: false,
  permissions: [...OWNER_PERMISSIONS],
  connectedAt: minutesAgo(5),
  sockets: 1,
  ...fields,
});

/** studio, a phone on Tailscale that has dropped, a read-only browser on the LAN, and two CLI / MCP tools. */
export const FIXTURE_CLIENTS: ConnectedClient[] = [
  client("cc_this", {
    current: true,
    name: "Hoorse",
    platform: "desktop",
    osVersion: "macOS 27.2",
  }),
  client("cc_phone", {
    name: "iPhone",
    platform: "ios",
    osVersion: "26.1",
    clientType: "mobile",
    route: "tailscale",
    encrypted: true,
    sockets: 0,
    connectedAt: minutesAgo(90),
  }),
  client("cc_web", { platform: "web", route: "lan", permissions: ["daemon.read", "session.read"] }),
  client("cc_cli", { clientType: "cli", appVersion: "0.8.17", connectedAt: minutesAgo(1) }),
  client("cc_mcp", {
    clientType: "mcp",
    appVersion: null,
    permissions: ["session.read", "session.write"],
  }),
];

registerSettingsFeature();
registerHostsFeature();
registerHostSettingsFeature();

function DevRouter(props: { target: Route }) {
  let done = false;
  effect(() => {
    if (done || route().kind === "startup") return;
    done = true;
    untracked(() => navigate(props.target));
  });
  return null;
}

void Promise.all([
  Storage.getItem(ROUTE_KEY),
  Storage.getItem(SERVICE_KEY),
  Storage.getItem(CLIENTS_KEY),
  Storage.getItem(LOGS_KEY),
  Storage.getItem(CATALOG_KEY),
  Storage.getItem(PROJECT_COLOUR_KEY),
])
  .catch(() => [null, null, null, null, null, null] as const)
  .then(([rawRoute, service, clients, logs, catalog, projectColour]) => {
    let target: Route = { kind: "settings", page: "hosts", hostId: "local" };
    try {
      if (rawRoute) target = JSON.parse(rawRoute) as Route;
    } catch {
      // keep the default
    }
    // "list": the hosts' connections carry `daemon.read`, and studio lists FIXTURE_CLIENTS.
    const core = projectColour === "two-hosts" ? projectColourCore() : createFixtureCore({ streamDelayMs: 1, connectedClients: clients === "list" });
    if (clients === "list") fixtureTransport(core).setConnectedClients(FIXTURE_CLIENTS);
    withExtFixtures(core);
    const daemon = extFixture(core).daemon;
    const sample = daemon.logs.daemon.entries[0];
    if (logs === "many" && sample)
      for (let index = 0; index < 300; index++)
        daemon.logs.daemon.entries.push({ ...sample, id: `prb_many_${index}`, message: `Synthetic problem ${index + 1}` });
    if (catalog === "many") {
      const data = fixtureTransport(core).data;
      const project = data.projects[0]!;
      for (let index = 0; index < 300; index++)
        data.projects.push({ ...project, id: `prj_many_${index}`, canonical: `${project.canonical}-many-${index}`, sandboxes: [], name: `Synthetic project ${index + 1}` });
      const model = data.models[0]!;
      for (let index = 0; index < 300; index++)
        data.models.push({ ...model, id: `many-model-${index}`, name: `Synthetic model ${index + 1}` });
    }
    const listLogs = daemon.listDaemonLogs.bind(daemon);
    let failLogRead: (() => void) | undefined;
    host.on("dev.logs-hold-refresh", () => {
      daemon.listDaemonLogs = async () => {
        await new Promise<void>((resolve) => { failLogRead = resolve; });
        throw new Error("logs read failed (fixture)");
      };
      const entry = daemon.logs.daemon.entries[0];
      if (entry) daemon.logs.daemon.entries.unshift({ ...entry, id: "prb_daemon_unseen", message: "An unseen problem" });
    });
    host.on("dev.logs-fail-refresh", () => failLogRead?.());
    host.on("dev.logs-restore", () => { daemon.listDaemonLogs = listLogs; });
    host.on("dev.projects-update-refuse", (payload) => {
      const input = (payload ?? {}) as { refuse?: boolean; hostId?: string };
      for (const target of core.hosts()) {
        if (input.hostId && input.hostId !== target.id) continue;
        extFixture(core, target.id).refuseProjectUpdate = input.refuse !== false;
      }
    });
    host.on("dev.projects-update-delay", (payload) => {
      const ms = Number((payload as { ms?: number } | null)?.ms ?? 0);
      for (const target of core.hosts()) extFixture(core, target.id).projectUpdateDelayMs = ms;
    });
    host.on("dev.mcp-reconnect-refuse", (message) => {
      extFixture(core).refuseMcpReconnect = typeof message === "string" ? message : null;
    });
    if (service === "version-error") fixtureTransport(core).openCodeVersion = "2.0.1";
    mount(() => (
      <HoorseApp core={core}>
        <DevRouter target={target} />
      </HoorseApp>
    ));
  });
