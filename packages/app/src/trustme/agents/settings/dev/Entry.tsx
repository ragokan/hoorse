// Dev entry for Trustme's agent settings sheet, new agent dialog and sharing (fixture Core, fixture daemon RPCs).
// Storage "@hoorse:dev/trustme-settings-scenario":
//   "owner"     Alex owns Harbor Assistant and shared it with Sam (settings sheet opens on it)
//   "shared"    Sam, with Harbor Assistant shared by Alex: a read-only sheet, "Owned by Alex"
//   "new"       Alex; the new agent dialog opens
//   "share"     Alex; the sharing dialog of Harbor Assistant opens
//   "refuse"    Alex; the first update is refused by the daemon ("No such agent")
// Storage "@hoorse:dev/trustme-settings-calls": the RPC calls the fixture daemon got (JSON list of [method, input]).
import { effect, mount, platform, Storage } from "nsh";
import { HoorseApp, route } from "../../../../app";
import { FOLDERS, FakeCallError, createFixtureCore, fixtureIds, fixtureTransport } from "../../../../core/fixtures";
import { withExtFixtures } from "../../../../core/ext/fixtures";
import { registerFeatures } from "../../../../features";
import type { PersonView } from "../../../people/types";
import { registerTrustme } from "../../runtime";
import { openNewAgent } from "../../new-agent/dialog";
import { openShare } from "../../share";
import { openAgentSettings } from "../sheet";
import type { AgentSettingsView } from "@hoorse/protocol/trustme/views";

export const SCENARIO_KEY = "@hoorse:dev/trustme-settings-scenario";
export const CALLS_KEY = "@hoorse:dev/trustme-settings-calls";
export const ROUTE_KEY = "@hoorse:dev/trustme-settings-route";

const svg = (body: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">${body}</svg>`)}`;
const avatar = (fill: string, letter: string) =>
  svg(`<rect width="64" height="64" rx="32" fill="${fill}"/><text x="32" y="42" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="700" fill="#ffffff">${letter}</text>`);

function RouteRecorder() {
  effect(() => {
    void Storage.setItem(ROUTE_KEY, JSON.stringify(route()));
  });
  return null;
}

interface Row {
  directory: string;
  name: string;
  owner: string;
  sharedWith: string[];
  settings: Omit<AgentSettingsView, "directory" | "name" | "owner" | "sharedWith" | "canEdit" | "canShare" | "canArchive" | "canDelete">;
  mainSessionId?: string;
}

function start(scenario: string): void {
  void Storage.setItem("harness.platform", platform.os);
  const core = createFixtureCore();
  const transport = fixtureTransport(core);
  withExtFixtures(core);
  const meId = scenario === "shared" ? "sam" : "alex";
  const people: PersonView[] = [
    { id: "alex", name: "Alex" },
    { id: "sam", name: "Sam", avatar: avatar("#0f766e", "S") },
    { id: "robin", name: "Robin", avatar: avatar("#b45309", "R") },
  ];
  const base = { archived: false, model: "claude-agent/claude-sonnet-5-6#high", instructionsSource: "file" as const, browser: false, web: true, images: true, google: { gmail: false, calendar: false }, messageAgents: [] as string[] };
  const rows: Row[] = [
    {
      directory: FOLDERS.harbor,
      name: "Harbor Assistant",
      owner: "alex",
      sharedWith: ["sam"],
      mainSessionId: fixtureIds.needsPermission,
      settings: { ...base, appearance: { glyph: "briefcase", color: "#1971c2" }, instructions: "Keep the harbour schedule.\nTell the household when a ferry is late.", google: { gmail: true, calendar: false, person: "alex" } },
    },
    { directory: FOLDERS.aurora, name: "Aurora Helper", owner: "alex", sharedWith: [], mainSessionId: fixtureIds.idle, settings: { ...base, instructions: "" } },
    { directory: FOLDERS.notes, name: "Notes Keeper", owner: "alex", sharedWith: ["sam"], settings: { ...base, instructions: "Keep notes." } },
  ];
  // Harbor's chats have its model, but in "stray" its main chat has kept another one.
  for (const session of transport.data.sessions) {
    if (session.location.directory !== FOLDERS.harbor || (scenario === "stray" && session.id === fixtureIds.needsPermission)) continue;
    session.model = { providerID: "claude-agent", id: "claude-sonnet-5-6", variant: "high" };
  }
  // Which chats were moved to which model; "half" refuses the first of them once.
  const moved: Record<string, unknown> = {};
  let halted = scenario !== "half";
  const api = core.host("local")!.api;
  const setModel = api.setModel.bind(api);
  api.setModel = async (sessionID, model) => {
    if (!halted) {
      halted = true;
      throw new FakeCallError(503, { message: "Busy" });
    }
    moved[sessionID] = model;
    await Storage.setItem(CALLS_KEY + "-models", JSON.stringify(moved));
    return setModel(sessionID, model);
  };
  const calls: unknown[] = [];
  let refused = false;
  const record = async (method: string, input: unknown) => {
    calls.push([method, input]);
    await Storage.setItem(CALLS_KEY, JSON.stringify(calls));
  };
  const find = (directory: unknown) => {
    const row = rows.find((candidate) => candidate.directory === directory);
    if (!row || (row.owner !== meId && !row.sharedWith.includes(meId))) throw new FakeCallError(400, { message: "No such agent" });
    return row;
  };
  const view = (row: Row): AgentSettingsView => ({ directory: row.directory, name: row.name, owner: row.owner, sharedWith: [...row.sharedWith], canEdit: row.owner === meId, canShare: row.owner === meId, canArchive: row.owner === meId, canDelete: row.owner === meId, ...row.settings });
  const listed = () =>
    rows
      .filter((row) => !row.settings.archived && (row.owner === meId || row.sharedWith.includes(meId)))
      .map((row) => ({ directory: row.directory, name: row.name, owner: row.owner, sharedWith: [...row.sharedWith], ...(row.mainSessionId ? { mainSessionId: row.mainSessionId } : {}) }));
  transport.addRpcHandler(async (method, input) => {
    if (!method.startsWith("trustme.")) return undefined;
    if (method === "trustme.people.list") return { output: { payload: { me: meId, people } } };
    if (method === "trustme.agents.list") return { output: { payload: { agents: listed() } } };
    await record(method, input);
    switch (method) {
      case "trustme.agent.settings":
        return { output: { payload: { settings: view(find(input?.directory)) } } };
      case "trustme.agent.update": {
        if (scenario === "refuse" && !refused) {
          refused = true;
          throw new FakeCallError(400, { message: "No such agent" });
        }
        const row = find(input?.directory);
        if (row.owner !== meId) throw new FakeCallError(400, { message: "Only the owner can change this agent" });
        if (typeof input?.name === "string") row.name = input.name;
        if (typeof input?.model === "string") row.settings.model = input.model;
        if (typeof input?.instructions === "string") row.settings.instructions = input.instructions;
        if (typeof input?.browser === "boolean") row.settings.browser = input.browser;
        if (typeof input?.web === "boolean") row.settings.web = input.web;
        if (typeof input?.images === "boolean") row.settings.images = input.images;
        if (Array.isArray(input?.messageAgents)) row.settings.messageAgents = input.messageAgents;
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { settings: view(row) } } };
      }
      case "trustme.agent.share": {
        const row = find(input?.directory);
        if (row.owner !== meId) throw new FakeCallError(400, { message: "Only the owner can share this agent" });
        row.sharedWith = Array.isArray(input?.sharedWith) ? input.sharedWith.filter((id: unknown): id is string => typeof id === "string") : [];
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { agent: { directory: row.directory, name: row.name, owner: row.owner, sharedWith: row.sharedWith } } } };
      }
      case "trustme.agent.archive": {
        const row = find(input?.directory);
        if (row.owner !== meId) throw new FakeCallError(400, { message: "Only the owner can archive this agent" });
        row.settings.archived = input?.archived === true;
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { archived: row.settings.archived } } };
      }
      case "trustme.agent.delete": {
        const row = find(input?.directory);
        if (row.owner !== meId) throw new FakeCallError(400, { message: "Only the owner can delete this agent" });
        rows.splice(rows.indexOf(row), 1);
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { deleted: true } } };
      }
      case "trustme.agent.create": {
        const directory = `/srv/agents/${String(input?.name ?? "new").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        rows.push({ directory, name: String(input?.name), owner: meId, sharedWith: [], mainSessionId: fixtureIds.idle, settings: { ...base, instructions: String(input?.instructions ?? "") } });
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { agent: { directory, name: String(input?.name), owner: meId, sharedWith: [], mainSessionId: fixtureIds.idle } } } };
      }
      case "trustme.agent.main":
        return { output: { payload: { sessionId: find(input?.directory).mainSessionId ?? fixtureIds.idle } } };
      default:
        return undefined;
    }
  });
  registerFeatures(core);
  registerTrustme(core);
  mount(() => (
    <HoorseApp core={core}>
      <RouteRecorder />
    </HoorseApp>
  ));
  const host = () => core.host("local");
  const openLater = (action: () => void) => {
    const timer = setInterval(() => {
      if (!host()) return;
      clearInterval(timer);
      setTimeout(action, 600);
    }, 100);
  };
  if (scenario === "new") openLater(() => openNewAgent(host()!));
  else if (scenario === "share") openLater(() => openShare(host()!, { directory: FOLDERS.harbor }));
  else openLater(() => openAgentSettings(host()!, FOLDERS.harbor));
}

void Storage.getItem(SCENARIO_KEY)
  .catch(() => null)
  .then((scenario) => start(scenario ?? "owner"));