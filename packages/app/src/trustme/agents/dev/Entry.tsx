// Dev entry for Trustme's agents UI (sidebar, Dashboard, author line, sharing) over the fixture Core. Test runs
// resolve #trustme to off.ts, so this entry registers the Trustme runtime directly (as index.ts does in a Trustme
// build), on top of Hoorse's features so the shell, session screen and side panel are present.
// Storage "@hoorse:dev/trustme-scenario":
//   "default"      Alex, four agents (Notes Keeper owned by Sam and shared with Alex)
//   "robin"        Robin connects: the daemon's list holds only the agents Robin owns or is shared on (none)
//   "share-error"  the first trustme.agent.share is refused; the next succeeds
//   "late"         the Trustme runtime registers 80 ms after mount (as index.ts's dynamic import does in a build)
// Storage "@hoorse:dev/trustme-share-probe": "1" shows a button per agent that opens its sharing sheet (the sidebar rows have
// no share button any more; agent settings open it in the app).
// Storage "@hoorse:dev/trustme-route-now": the current route as JSON.
// Storage "@hoorse:dev/trustme-shares" / "-mains": the share inputs and opened directories (JSON).
// Alex's agents answer trustme.agent.settings for the sharing dialog; Sam's open read-only.
import { effect, mount, platform, Storage, View } from "nsh";
import { HoorseApp, route } from "../../../app";
import { FOLDERS, FakeCallError, createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../../../features";
import { registerTrustme, registerTrustmeSidebar } from "../runtime";
import { openShare } from "../share";
import { agentKey } from "../types";
import { Pressable, UiText } from "../../../ui";
import type { AgentView } from "../types";
import type { PersonView } from "../../people/types";
import { installHouseholdApproval } from "../../chat/dev/fixture";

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

export const SHARE_PROBE_KEY = "@hoorse:dev/trustme-share-probe";

// On the Dashboard only, where the tests press it: in a chat it would sit over the header's Files and Settings, and the web
// target's presses land on what is on top.
function ShareProbe(props: { agents: () => AgentView[]; host: Parameters<typeof openShare>[0] }) {
  return (
    <If when={route().kind === "dashboard"}>
      <View class="absolute right-2 top-2 flex-row gap-1" testID="trustme-share-probe">
        <Each of={props.agents()} key={(agent) => agent.directory}>
          {(agent) => (
            <Pressable testID={"trustme-agent-share-" + agentKey(agent())} class="min-h-[44px] min-w-[44px] items-center justify-center rounded-(--radius-small) bg-surface2" onPress={() => openShare(props.host, agent())}>
              <UiText size="xs">{"S"}</UiText>
            </Pressable>
          )}
        </Each>
      </View>
    </If>
  );
}

function start(scenario: string, probe: boolean): void {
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
  installHouseholdApproval(transport);

  const people: PersonView[] = [
    { id: "alex", name: "Alex" },
    { id: "sam", name: "Sam", avatar: avatar("#0f766e", "S") },
    { id: "robin", name: "Robin", avatar: avatar("#b45309", "R") },
  ];
  const meId = scenario === "robin" ? "robin" : "alex";
  const agents: AgentView[] = [
    {
      directory: FOLDERS.aurora,
      name: "Aurora Helper",
      icon: { color: "orange" },
      owner: "alex",
      sharedWith: ["sam", "robin"],
      mainSessionId: fixtureIds.idle,
      activity: { lastMessage: { text: "Your week is planned.", time: Date.now() - 5 * 60_000, role: "assistant" }, running: false, needsYou: 0, unread: 0 },
    },
    {
      directory: FOLDERS.harbor,
      name: "Harbor Assistant",
      icon: { color: "teal" },
      owner: "alex",
      sharedWith: ["sam"],
      mainSessionId: fixtureIds.needsPermission,
      activity: { lastMessage: { text: "Book the table for Friday?", time: Date.now() - 2 * 3_600_000, role: "user", author: "sam" }, running: false, needsYou: 1, unread: 0 },
    },
    {
      directory: FOLDERS.lab,
      name: "Signal Lab",
      icon: { color: "violet", image: signalIcon() },
      owner: "alex",
      sharedWith: ["sam", "robin"],
      mainSessionId: fixtureIds.working,
      activity: { lastMessage: { text: "Checking the signal logs", time: Date.now() - 60_000, role: "assistant" }, running: true, needsYou: 0, unread: 0 },
    },
    {
      directory: FOLDERS.notes,
      name: "Notes Keeper",
      icon: { color: "rose" },
      owner: "sam",
      sharedWith: ["alex"],
      activity: { running: false, needsYou: 0, unread: 2 },
    },
  ];
  const copyAgent = (agent: AgentView): AgentView => ({ ...agent, ...(agent.icon ? { icon: { ...agent.icon } } : {}), sharedWith: [...agent.sharedWith] });
  const visible = () => {
    const person = people.find((entry) => entry.id === meId)!;
    return agents.filter((agent) => agent.owner === person.id || agent.sharedWith.includes(person.id)).map(copyAgent);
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
        // The agent's own owner and sharing; the rest of its settings are the defaults.
        return {
          output: {
            payload: {
              settings: {
                directory: target.directory,
                name: target.name,
                owner: target.owner,
                sharedWith: target.sharedWith.filter((id) => id !== target.owner),
                archived: false,
                model: "claude-agent/claude-sonnet-5-5#high",
                instructions: "",
                instructionsSource: "file",
                browser: false,
                web: true,
                images: true,
                google: { gmail: false, calendar: false },
                messageAgents: [],
                canEdit: meId === target.owner,
                canShare: meId === target.owner,
                canArchive: meId === target.owner,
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
      {probe ? <ShareProbe agents={visible} host={core.host("local")!} /> : null}
    </HoorseApp>
  ));
}

void Promise.all([Storage.getItem(SCENARIO_KEY), Storage.getItem(SHARE_PROBE_KEY)])
  .catch(() => [null, null] as const)
  .then(([scenario, probe]) => start(scenario ?? "default", probe === "1"));
