// Dev entry for the Trustme Dashboard (Inbox, Schedules, Today, the agents grid) over the fixture Core. Test runs resolve
// #trustme to off.ts, so this entry registers the Trustme runtime directly, as index.ts does in a Trustme build.
// Storage "@hoorse:dev/trustme-dashboard-scenario":
//   "default"  four agents: an approval, a question, three finished turns, two schedules (one paused), a run today
//   "empty"    no agents visible: every list shows its empty state
// Storage "@hoorse:dev/trustme-route-now": the current route as JSON. "@hoorse:dev/trustme-dashboard-reads": read agents.
import { effect, mount, Storage } from "nsh";
import { HoorseApp, route } from "../../../app";
import { FOLDERS, createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../../../features";
import { registerTrustme, registerTrustmeSidebar } from "../../agents/runtime";
import type { PersonView } from "../../people/types";
import type { AgentView } from "../../agents/types";
import { installHouseholdApproval } from "../../chat/dev/fixture";

export const SCENARIO_KEY = "@hoorse:dev/trustme-dashboard-scenario";
export const ROUTE_KEY = "@hoorse:dev/trustme-route-now";
export const READS_KEY = "@hoorse:dev/trustme-dashboard-reads";

const svgUri = (width: number, height: number, body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`)}`;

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

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

function fixtureAgents(): AgentView[] {
  return [
    {
      directory: FOLDERS.aurora,
      name: "Aurora Helper",
      icon: { color: "orange" },
      owner: "alex",
      sharedWith: [],
      mainSessionId: fixtureIds.idle,
      activity: {
        running: false,
        needsYou: 0,
        unread: 1,
        lastMessage: { text: "Standup notes are ready for review.", time: minutesAgo(12), role: "assistant" },
      },
    },
    {
      directory: FOLDERS.harbor,
      name: "Harbor Assistant",
      icon: { color: "teal" },
      owner: "alex",
      sharedWith: ["sam"],
      mainSessionId: fixtureIds.needsPermission,
      activity: {
        running: true,
        needsYou: 1,
        unread: 0,
        lastMessage: { text: "Can you email me my share of dinner?", time: minutesAgo(4), role: "user", author: "sam" },
      },
    },
    {
      directory: FOLDERS.lab,
      name: "Signal Lab",
      icon: { color: "violet", override: signalIcon() },
      owner: "alex",
      sharedWith: [],
      mainSessionId: fixtureIds.working,
      activity: {
        running: false,
        needsYou: 0,
        unread: 2,
        lastMessage: { text: "Cleared the noisy alerts; two left to tune.", time: minutesAgo(95), role: "assistant" },
      },
    },
    {
      directory: FOLDERS.notes,
      name: "Notes Keeper",
      icon: { color: "rose" },
      owner: "alex",
      sharedWith: ["sam"],
      activity: {
        running: false,
        needsYou: 1,
        unread: 1,
        lastMessage: { text: "Saved the trip checklist.", time: minutesAgo(60 * 26), role: "assistant" },
      },
    },
  ];
}

function start(scenario: string): void {
  void Storage.setItem("harness.platform", "dev");
  const core = createFixtureCore();
  const transport = fixtureTransport(core);
  const fixtures = withExtFixtures(core);
  const local = fixtures.get("local")!;
  const standup = local.automations.find((automation) => automation.id === "aut_fx_standup");
  if (standup) {
    standup.lastRunAt = Date.now();
    standup.lastOutcome = "fired";
  }
  // The approval's session sits in Harbor's folder, the question's in Notes Keeper's.
  const place = (sessionId: string, directory: string) => {
    const session = transport.data.sessions.find((entry) => entry.id === sessionId);
    if (session) session.location = { directory };
  };
  place(fixtureIds.needsPermission, FOLDERS.harbor);
  place(fixtureIds.needsAnswer, FOLDERS.notes);
  // The fixture's other pending edit belongs to no visible agent's folder: it stays out of the Inbox.
  place(fixtureIds.longTimeline, FOLDERS.auroraWorktree);
  const retitle = (sessionId: string, title: string) => {
    const session = transport.data.sessions.find((entry) => entry.id === sessionId);
    if (session) session.title = title;
  };
  retitle(fixtureIds.idle, "Aurora Helper");
  retitle(fixtureIds.needsPermission, "Harbor Assistant");
  retitle(fixtureIds.working, "Signal Lab");
  installHouseholdApproval(transport);

  const people: PersonView[] = [
    { id: "alex", name: "Alex" },
    { id: "sam", name: "Sam", avatar: avatar("#0f766e", "S") },
  ];
  const agents = scenario === "empty" ? [] : fixtureAgents();
  const reads: string[] = [];
  transport.addRpcHandler(async (method, input) => {
    switch (method) {
      case "trustme.people.list":
        return { output: { payload: { me: "alex", people } } };
      case "trustme.agents.list":
        return { output: { payload: { agents } } };
      case "trustme.agent.read": {
        const target = agents.find((agent) => agent.directory === input?.directory);
        if (target) target.activity = { ...target.activity, unread: 0 };
        reads.push(String(input?.directory));
        await Storage.setItem(READS_KEY, JSON.stringify(reads));
        transport.emit("trustme.agents.changed", {});
        return { output: { payload: { ok: true } } };
      }
      case "trustme.agent.main": {
        const target = agents.find((agent) => agent.directory === input?.directory);
        if (!target) return undefined;
        target.mainSessionId ??= fixtureIds.notes;
        return { output: { payload: { sessionId: target.mainSessionId } } };
      }
      default:
        return undefined;
    }
  });

  registerFeatures(core);
  registerTrustme(core);
  registerTrustmeSidebar();
  mount(() => (
    <HoorseApp core={core}>
      <RouteRecorder />
    </HoorseApp>
  ));
}

void Storage.getItem(SCENARIO_KEY)
  .catch(() => null)
  .then((scenario) => start(scenario ?? "default"));
