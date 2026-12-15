// Dev entry for Trustme's agents UI (sidebar, Dashboard, author line, sharing) over the fixture Core. Test runs
// resolve #trustme to off.ts, so this entry registers the Trustme runtime directly (as index.ts does in a Trustme
// build), on top of Hoorse's features so the shell, session screen and side panel are present.
// Storage "@hoorse:dev/trustme-scenario":
//   "default"      Alex (seesAll), four agents (two private shared with Alex and Sam)
//   "robin"        Robin connects: seesAll false, the daemon's list omits the private agents not shared with Robin
//   "share-error"  the first trustme.agent.share is refused; the next succeeds
//   "late"         the Trustme runtime registers 80 ms after mount (as index.ts's dynamic import does in a build)
// Storage "@hoorse:dev/trustme-route-now": the current route as JSON.
// Storage "@hoorse:dev/trustme-shares" / "-mains": the share inputs and opened directories (JSON).
// Alex owns every agent here; trustme.agent.settings answers for the sharing dialog.
import { effect, mount, platform, Storage } from "nsh";
import { HoorseApp, route } from "../../../app";
import { FOLDERS, FakeCallError, createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../../../features";
import { registerTrustme, registerTrustmeSidebar } from "../runtime";
import type { AgentView } from "../types";
import type { PersonView } from "../../people/types";

export const SCENARIO_KEY = "@hoorse:dev/trustme-scenario";
export const ROUTE_KEY = "@hoorse:dev/trustme-route-now";
export const SHARES_KEY = "@hoorse:dev/trustme-shares";
export const MAINS_KEY = "@hoorse:dev/trustme-mains";
export const LIST_READS_KEY = "@hoorse:dev/trustme-list-reads";

const svgUri = (width: number, height: number, body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`) }`.trim();

function avatar(fill: string, letter: string): string {
  return svgUri(
    64,
    64,
    `<rect width="64" height="64" rx="32" fill="${fill}"/><text x="32" y="42" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="700" fill="#ffffff">${letter}</text>`,
  );
}

function signalIcon(): string {
  return svgUri(
    64,
    64,
    '<rect width="64" height="64" rx="16" fill="#4c1d95"/><path d="M10 32h10l6-16 10 32 8-22 6 10h14" fill="none" stroke="#ffffff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
  );
}

function RouteRecorder() {
  effect(() => {
    const now = route();
    void Storage.setItem(ROUTE_KEY, JSON.stringify(now));
  });
  return null;
}

function start(scenario: string): void {
  // The real target this run uses ("web", "android", "ios", "macos" or "headless"), for frame harnesses.
  void Storage.setItem("harness.platform", platform.os);
  const core = createFixtureCore();
  const transport = fixtureTransport(core);
  const fixtures = withExtFixtures(core);
  const local = fixtures.get("local")!;
  // A deterministic today run for the Dashboard's Today section.
  const standup = local.automations.find((automation) => automation.id === "aut_fx_standup");
  if (standup) {
    standup.lastRunAt = Date.now();
    standup.lastOutcome = "fired";
  }
  // Hoorse's fixture puts ses_fx_working in aurora's folder; Signal Lab's main conversation belongs in its own folder.
  const workingSession = transport.data.sessions.find((entry) => entry.id === fixtureIds.working);
  if (workingSession) workingSession.location = { directory: FOLDERS.lab };
  // The Aurora Helper main conversation (ses_fx_idle) has one user message from Sam.
  const firstUser = (transport.data.messages[fixtureIds.idle] ?? []).find((message) => message.type === "user");
  if (firstUser) firstUser.metadata = { trustme: { author: "sam" } };
  // Name each agent's main session after the agent: test runs resolve #trustme to off.ts, so the shared header does
  // not read the Trustme sessionTitle hook here (a Trustme build gets the same name from the hook); frames look right.
  const retitle = (sessionId: string, title: string) => {
    const session = transport.data.sessions.find((entry) => entry.id === sessionId);
    if (session) session.title = title;
  };
  retitle(fixtureIds.idle, "Aurora Helper");
  retitle(fixtureIds.needsPermission, "Harbor Assistant");
  retitle(fixtureIds.working, "Signal Lab");
  retitle(fixtureIds.notes, "Notes Keeper");

  const people: PersonView[] = [
    { id: "alex", name: "Alex", seesAll: true },
    { id: "sam", name: "Sam", avatar: avatar("#0f766e", "S"), seesAll: false },
    { id: "robin", name: "Robin", avatar: avatar("#b45309", "R"), seesAll: false },
  ];
  const meId = scenario === "robin" ? "robin" : "alex";
  const agents: AgentView[] = [
    {
      directory: FOLDERS.aurora,
      name: "Aurora Helper",
      icon: { color: "orange" },
      private: false,
      sharedWith: [],
      mainSessionId: fixtureIds.idle,
    },
    {
      directory: FOLDERS.harbor,
      name: "Harbor Assistant",
      icon: { color: "teal" },
      private: true,
      sharedWith: ["alex", "sam"],
      mainSessionId: fixtureIds.needsPermission,
    },
    {
      directory: FOLDERS.lab,
      name: "Signal Lab",
      icon: { color: "violet", override: signalIcon() },
      private: false,
      sharedWith: [],
      mainSessionId: fixtureIds.working,
    },
    {
      directory: FOLDERS.notes,
      name: "Notes Keeper",
      icon: { color: "rose" },
      private: true,
      sharedWith: ["alex", "sam"],
    },
  ];
  const copyAgent = (agent: AgentView): AgentView => ({ ...agent, ...(agent.icon ? { icon: { ...agent.icon } } : {}), sharedWith: [...agent.sharedWith] });
  const visible = () => {
    const person = people.find((entry) => entry.id === meId)!;
    return agents.filter((agent) => person.seesAll || !agent.private || agent.sharedWith.includes(person.id)).map(copyAgent);
  };
  const shares: { directory: string; sharedWith: string[] }[] = [];
  const mains: string[] = [];
  let listReads = 0;
  let shareFailed = false;
  transport.addRpcHandler(async (method, input) => {
    switch (method) {
      case "trustme.people.list":
        return { output: { payload: { me: meId, people: people.map((person) => ({ ...person })) } } };
      case "trustme.agents.list": {
        listReads++;
        await Storage.setItem(LIST_READS_KEY, String(listReads));
        return { output: { payload: { agents: visible() } } };
      }
      case "trustme.agent.share": {
        if (scenario === "share-error" && !shareFailed) {
          shareFailed = true;
          throw new FakeCallError(500, { message: "Could not save sharing." });
        }
        const target = agents.find((agent) => agent.directory === input?.directory);
        if (!target) throw new FakeCallError(404, { message: "That agent is not on this host." });
        target.sharedWith = Array.isArray(input?.sharedWith)
          ? input.sharedWith.filter((id: unknown): id is string => typeof id === "string")
          : [];
        shares.push({ directory: target.directory, sharedWith: [...target.sharedWith] });
        await Storage.setItem(SHARES_KEY, JSON.stringify(shares));
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { agent: copyAgent(target) } } };
      }
      case "trustme.agent.settings": {
        const target = agents.find((agent) => agent.directory === input?.directory);
        if (!target) throw new FakeCallError(400, { message: "No such agent" });
        // Alex owns every fixture agent; the rest of its settings are the defaults.
        return {
          output: {
            payload: {
              settings: {
                directory: target.directory,
                name: target.name,
                owner: "alex",
                sharedWith: target.sharedWith.filter((id) => id !== "alex"),
                archived: false,
                model: "claude-agent/claude-sonnet-5-5#high",
                instructions: "",
                instructionsSource: "file",
                browser: false,
                google: { gmail: false, calendar: false },
                messageAgents: [],
                canEdit: meId === "alex",
                canShare: meId === "alex",
                canArchive: meId === "alex",
              },
            },
          },
        };
      }
      case "trustme.agent.main": {
        const target = agents.find((agent) => agent.directory === input?.directory);
        if (!target) throw new FakeCallError(404, { message: "That agent is not on this host." });
        if (!target.mainSessionId) target.mainSessionId = fixtureIds.notes;
        mains.push(target.directory);
        await Storage.setItem(MAINS_KEY, JSON.stringify(mains));
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { sessionId: target.mainSessionId } } };
      }
      default:
        return undefined;
    }
  });

  registerFeatures(core);
  if (scenario === "late") {
    setTimeout(() => {
      registerTrustme(core);
      registerTrustmeSidebar();
    }, 80);
  } else {
    registerTrustme(core);
    registerTrustmeSidebar();
  }
  mount(() => (
    <HoorseApp core={core}>
      <RouteRecorder />
    </HoorseApp>
  ));
}

void Promise.all([Storage.getItem(SCENARIO_KEY)])
  .catch(() => [null] as const)
  .then(([scenario]) => start(scenario ?? "default"));
