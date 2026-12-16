// Dev entry for Trustme's agent page (src/trustme/chat) over the fixture core. Test runs resolve #trustme to off.ts, so
// this entry registers the Trustme runtime directly (as index.ts does in a Trustme build). Harbor Assistant's main chat
// (a checklist, a widget, a permission card) and two extra chats are in its folder (fixture.ts).
// Storage "@hoorse:dev/chat-attach": "1" attaches the folder's shopping list to the main chat's composer.
import { effect, mount, platform, signal, Storage } from "nsh";
import { HoorseApp } from "../../../app";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import { registerFeatures } from "../../../features";
import { addToChat } from "../../../features/composer/add-to-chat";
import { registerTrustme, registerTrustmeSidebar } from "../../agents/runtime";
import { genuiBuild } from "../../genui/slot";
import { registerGenui } from "../../../features/timeline/logic/genui-registry";
import type { AgentView } from "../../agents/types";
import type { PersonView } from "../../people/types";
import { AGENT_DIRECTORY, installAgentFixture, MAIN_SESSION_ID } from "./fixture";

export const ATTACH_KEY = "@hoorse:dev/chat-attach";

void Storage.setItem("harness.platform", platform.os);
const now = Date.now();
const core = createFixtureCore({ autoReply: false, streamDelayMs: 1, offlineHost: false, now });
const transport = fixtureTransport(core);
installAgentFixture(transport, now);

const people: PersonView[] = [
  { id: "alex", name: "Alex", seesAll: true },
  { id: "sam", name: "Sam", seesAll: false },
];
const agents: AgentView[] = [
  { directory: AGENT_DIRECTORY, name: "Harbor Assistant", icon: { color: "teal" }, private: true, sharedWith: ["alex", "sam"], mainSessionId: MAIN_SESSION_ID },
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

mount(() => (
  <HoorseApp core={core}>
    <AttachShoppingList />
  </HoorseApp>
));
