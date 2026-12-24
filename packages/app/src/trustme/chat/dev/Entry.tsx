// Dev entry for Trustme's agent page (src/trustme/chat) over the fixture core. Test runs resolve #trustme to off.ts, so
// this entry registers the Trustme runtime directly (as index.ts does in a Trustme build). Harbor Assistant's main chat
// (a split-cost widget, a permission card) and two extra chats are in its folder (fixture.ts).
// Storage "@hoorse:dev/chat-attach": "1" attaches the folder's shopping list to the main chat's composer;
// "@hoorse:dev/genui-frame-url": where a browser's widget frames load from (trustme/daemon/genui/dev-frame-server.ts).
// The host sends "emit" ({ type, data }) to play an OpenCode event (a tool call written live).
import { effect, host, mount, platform, signal, Storage } from "nsh";
import { HoorseApp } from "../../../app";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { registerFeatures } from "../../../features";
import { addToChat } from "../../../features/composer/add-to-chat";
import { registerTrustme, registerTrustmeSidebar } from "../../agents/runtime";
import { genuiBuild } from "../../genui/slot";
import { setWidgetFrameUrl } from "../../genui/WidgetCard";
import { registerGenui } from "../../../features/timeline/logic/genui-registry";
import type { AgentView } from "../../agents/types";
import type { PersonView } from "../../people/types";
import { AGENT_DIRECTORY, installAgentFixture, MAIN_SESSION_ID } from "./fixture";

export const ATTACH_KEY = "@hoorse:dev/chat-attach";

export const FRAME_URL_KEY = "@hoorse:dev/genui-frame-url";

void Storage.setItem("harness.platform", platform.os);
const now = Date.now();
const core = createFixtureCore({ autoReply: false, streamDelayMs: 1, offlineHost: false, now });
const transport = fixtureTransport(core);
installAgentFixture(transport, now);

const people: PersonView[] = [
  { id: "alex", name: "Alex" },
  { id: "sam", name: "Sam" },
];
const agents: AgentView[] = [
  {
    directory: AGENT_DIRECTORY,
    name: "Harbor Assistant",
    icon: { color: "teal" },
    owner: "alex",
    sharedWith: ["sam"],
    mainSessionId: MAIN_SESSION_ID,
    // The main chat's permission card is pending.
    activity: { lastMessage: { text: "Three ways it is 14 each, with the tip in.", time: now - 60_000, role: "assistant" }, running: false, needsYou: 1, unread: 0 },
  },
];
transport.addRpcHandler(async (method) => {
  switch (method) {
    case "trustme.people.list":
      return { output: { payload: { me: "alex", people: people.map((person) => ({ ...person })) } } };
    case "trustme.agents.list":
      return { output: { payload: { agents: agents.map((agent) => ({ ...agent, sharedWith: [...agent.sharedWith] })) } } };
    case "trustme.agent.main":
      return { output: { payload: { sessionId: MAIN_SESSION_ID } } };
    default:
      return undefined;
  }
});

host.on<{ type: string; data: Record<string, unknown> }>("emit", (event) => {
  transport.emit(event.type, event.data);
});

registerFeatures(core);
registerTrustme(core);
registerTrustmeSidebar();
registerGenui(genuiBuild);

const hostStore = core.host("local")!;

/** Attaches the shopping list once the host is connected (the composer's Add to chat path). */
function AttachShoppingList() {
  const done = signal(false);
  effect(() => {
    if (done() || !hostStore.connected()) return;
    done.set(true);
    void Storage.getItem(ATTACH_KEY).then((value) => {
      if (value === "1") addToChat(core, { session: { hostId: "local", sessionId: MAIN_SESSION_ID }, folder: AGENT_DIRECTORY, path: "shopping-list.md", selection: { kind: "whole_file" } });
    });
  });
  return null;
}

// No daemon serves /genui/frame here: in a browser the widget frames load from the dev frame server the tests name.
void Storage.getItem(FRAME_URL_KEY).then((url) => {
  if (url) setWidgetFrameUrl(url);
  mount(() => (
    <HoorseApp core={core}>
      <AttachShoppingList />
    </HoorseApp>
  ));
});
