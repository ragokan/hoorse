// Dev entry for the Trustme sidebar over the fixture Core, with as many agents as the scenario says.
// Storage "@hoorse:dev/trustme-shell-scenario": "zero" (no agents), "one", "many" (14 agents: every group, long Turkish
// names, pictures), "faces" (an agent in each state), "reads" (counts trustme.agent.read calls into "@hoorse:dev/trustme-shell-reads").
import { mount, platform, Storage } from "nsh";
import { HoorseApp } from "../../../app";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../../../features";
import { registerTrustme, registerTrustmeSidebar } from "../../agents/runtime";
import type { AgentView } from "../../agents/types";

export const SCENARIO_KEY = "@hoorse:dev/trustme-shell-scenario";
export const READS_KEY = "@hoorse:dev/trustme-shell-reads";

const MIN = 60_000;
const COLORS = ["orange", "teal", "violet", "rose", "blue", "green"];

function picture(fill: string, body: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="${fill}"/>${body}</svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

const PICTURES = [
  picture("#4c1d95", '<path d="M10 32h10l6-16 10 32 8-22 6 10h14" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>'),
  picture("#0f766e", '<circle cx="32" cy="32" r="14" fill="none" stroke="#fff" stroke-width="5"/>'),
];

const NAMES = [
  "Home Base", "Sağlık - Robin", "Yazlık İçin Ev Bulma", "Fitness Tracker", "Kiler Düzeni ve Haftalık Yemek Planı Hazırlama Yardımcısı",
  "Trail Planner", "Dance Notes", "Kite & Sails", "Ekinoks", "KOŞU Hakkında", "Map Agent", "Icon Gen", "Garage", "Joke Research",
];

function agent(index: number, count: number): AgentView {
  const name = NAMES[index % NAMES.length]!;
  const slug = "agent-" + String(index + 1);
  const base: AgentView = {
    directory: "/agents/" + slug,
    name,
    icon: { color: COLORS[index % COLORS.length]!, ...(index % 5 === 1 ? { override: PICTURES[index % 2] } : {}) },
    owner: "alex",
    sharedWith: index % 4 === 0 ? ["sam"] : [],
    activity: { running: false, needsYou: 0, unread: 0 },
  };
  const last = { time: Date.now() - (index * 37 + 1) * MIN, role: index % 3 === 0 ? ("user" as const) : ("assistant" as const) };
  const text = index % 3 === 0 ? "Can you check the order for Friday and tell me when it arrives?" : "I found two options and wrote them into the plan.";
  const withLast = { ...base, activity: { ...base.activity, lastMessage: { ...last, text, ...(last.role === "user" ? { author: "sam" } : {}) } } };
  if (index === 0) return { ...withLast, mainSessionId: fixtureIds.idle };
  if (index < 2 && count > 1) return { ...withLast, activity: { ...withLast.activity, needsYou: 2 } };
  if (index === 3 || index === 8) return { ...withLast, activity: { ...withLast.activity, unread: index === 3 ? 3 : 120 } };
  if (index === 5 || index === 11) return { ...withLast, activity: { ...withLast.activity, running: true } };
  return index === 13 ? { ...base, activity: base.activity } : withLast;
}

/** Scenario "faces": one agent in each state, on the daemon's colours, and one with a picture a person uploaded. */
const FACES: readonly (readonly [name: string, color: string, session: string, activity?: Partial<AgentView["activity"]>])[] = [
  ["Holiday Plans", "#e8590c", fixtureIds.needsAnswer, { needsYou: 1 }],
  ["Money", "#f08c00", fixtureIds.readyToReview, { unread: 2 }],
  ["Garden", "#2f9e44", fixtureIds.failed],
  ["Shopping", "#0c8599", fixtureIds.working, { running: true }],
  ["Homework", "#1971c2", fixtureIds.notes],
  ["Health", "#6741d9", fixtureIds.idle],
  ["Old Letters", "#495057", fixtureIds.done],
  ["Family Photos", "#c2255c", fixtureIds.childRunning, { running: true }],
];
/** The start of the 256 px PNG the daemon draws for an icon on a colour (trustme/daemon/icons.ts); the app reads no further. */
const drawnTile = (_color: string) => "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAAA";

function faceAgents(): AgentView[] {
  return FACES.map(([name, color, mainSessionId, activity], index) => ({
    directory: "/agents/" + name.toLowerCase().replace(" ", "-"),
    name,
    icon: { color, override: name === "Family Photos" ? PICTURES[1]! : drawnTile(color) },
    owner: "alex",
    sharedWith: [],
    mainSessionId,
    activity: { running: false, needsYou: 0, unread: 0, lastMessage: { text: "I wrote it into the plan.", time: Date.now() - (index * 9 + 2) * MIN, role: "assistant" }, ...activity },
  }));
}
function start(scenario: string): void {
  void Storage.setItem("harness.platform", platform.os);
  const core = createFixtureCore();
  const transport = fixtureTransport(core);
  withExtFixtures(core);
  const count = scenario === "zero" ? 0 : scenario === "one" ? 1 : 14;
  const agents = scenario === "faces" ? faceAgents() : Array.from({ length: count }, (_, index) => agent(index, count));
  let reads = 0;
  transport.addRpcHandler(async (method, input) => {
    switch (method) {
      case "trustme.people.list":
        return { output: { payload: { me: "alex", people: [{ id: "alex", name: "Alex" }, { id: "sam", name: "Sam" }] } } };
      case "trustme.agents.list":
        return { output: { payload: { agents } } };
      case "trustme.agent.main":
        return { output: { payload: { sessionId: agents.find((entry) => entry.directory === input?.directory)?.mainSessionId ?? fixtureIds.idle } } };
      case "trustme.agent.read":
        reads++;
        await Storage.setItem(READS_KEY, JSON.stringify({ count: reads, last: input?.directory ?? null }));
        return { output: { payload: { ok: true } } };
      default:
        return undefined;
    }
  });
  if (scenario === "faces") {
    // Each main conversation sits in its agent's folder, and Shopping has two more chats.
    const folders = new Map(agents.map((entry) => [entry.mainSessionId, entry.directory]));
    for (const extra of [fixtureIds.needsPermission, fixtureIds.agedDone]) folders.set(extra, "/agents/shopping");
    for (const session of transport.data.sessions) session.location = { directory: folders.get(session.id) ?? session.location.directory };
    transport.startBackgroundShell(fixtureIds.notes); // Homework waits for it
  }
  registerFeatures(core);
  registerTrustme(core);
  registerTrustmeSidebar();
  mount(() => <HoorseApp core={core} />);
}

void Storage.getItem(SCENARIO_KEY)
  .catch(() => null)
  .then((scenario) => start(scenario ?? "many"));
