// The agent page's fixture: Harbor Assistant's folder with its main chat (a checklist, a widget, a permission card
// pending) and two extra chats, one with a reply. Pure data over the fixture core; the dev entry and the screens tests share it.
import type { SessionInfo } from "../../../core";
import { FOLDERS, fixtureIds, type FakeTransport } from "../../../core/fixtures";
import type { MessageInfo } from "../../../core/types";
import { SCENARIOS } from "../../genui/dev/scenarios";

export const AGENT_DIRECTORY = FOLDERS.harbor;
export const MAIN_SESSION_ID = fixtureIds.needsPermission;
export const GROCERIES_SESSION_ID = "ses_fx_chat_groceries";
export const PACKING_SESSION_ID = "ses_fx_chat_packing";
/** The split-cost widget's part id: its timeline card is `genui-widget-<id>`. */
export const WIDGET_PART_ID = SCENARIOS.widgets![0]!.parts[0]!.id;

const MIN = 60_000;
const HOUR = 60 * MIN;

function textMessage(id: string, at: number, type: "user" | "assistant", body: string, author?: string): MessageInfo {
  if (type === "user") {
    return { id, type, text: body, time: { created: at }, ...(author ? { metadata: { trustme: { author } } } : {}) } as MessageInfo;
  }
  return {
    id,
    type,
    agent: "build",
    model: { providerID: "claude-agent", id: "claude-sonnet-5-5" },
    content: [{ type: "text", text: body }],
    cost: 0.02,
    tokens: { input: 1200, output: 180 },
    time: { created: at, firstToken: at + 400, completed: at + 3000 },
    finish: "stop",
  } as MessageInfo;
}

function toolMessage(id: string, at: number, parts: { id: string; name: string; input: Record<string, unknown> }[]): MessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "claude-agent", id: "claude-sonnet-5-5" },
    content: parts.map((part) => ({
      type: "tool",
      id: part.id,
      name: part.name,
      state: { status: "completed", input: part.input, content: [{ type: "text", text: "ok" }], metadata: {} },
      time: { created: at, ran: at + 100, completed: at + 200 },
    })),
    cost: 0,
    tokens: { input: 1, output: 1 },
    time: { created: at, firstToken: at + 10, completed: at + 300 },
    finish: "stop",
  } as MessageInfo;
}

/** The main chat's conversation: a household question, a checklist and a split-cost widget, then the open permission. */
export function mainMessages(now: number): MessageInfo[] {
  const at = now - 2 * HOUR;
  const checklist = SCENARIOS.checklist![0]!.parts[0]!;
  const widget = SCENARIOS.widgets![0]!.parts[0]!;
  return [
    textMessage("msg_fx_main_1", at, "user", "What is on for the weekend? Keep it short.", "sam"),
    textMessage("msg_fx_main_2", at + MIN, "assistant", "Two errands and one trip. Tick what is done."),
    toolMessage("msg_fx_main_3", at + 2 * MIN, [{ id: checklist.id, name: "render_spec", input: checklist.input }]),
    textMessage("msg_fx_main_4", at + 4 * MIN, "user", "Can you split the dinner bill three ways?"),
    toolMessage("msg_fx_main_5", at + 5 * MIN, [{ id: widget.id, name: "show_widget", input: widget.input }]),
  ];
}

/** An extra chat's session record: the folder's, not a subagent, updated at `updated`. */
export function chatSession(id: string, title: string, created: number, updated: number): SessionInfo {
  return {
    id,
    projectID: "prj_harbor",
    agent: "build",
    model: { providerID: "claude-agent", id: "claude-sonnet-5-5" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created, updated, idle: updated, viewed: updated },
    title,
    location: { directory: AGENT_DIRECTORY },
  } as SessionInfo;
}

/** Installs the agent's folder into a fake transport: the two extra chats, and the main chat's conversation. */
export function installAgentFixture(transport: FakeTransport, now: number): void {
  const groceries = chatSession(GROCERIES_SESSION_ID, "Weekend groceries", now - 3 * HOUR, now - 20 * MIN);
  const packing = chatSession(PACKING_SESSION_ID, "Packing list", now - 26 * HOUR, now - 5 * HOUR);
  for (const session of [groceries, packing]) {
    transport.sessions.set(session.id, session);
    transport.data.sessions.push(session);
  }
  const base = transport.timelines.get(fixtureIds.idle);
  if (!base) throw new Error("The fixture has no timeline to copy.");
  transport.timelines.set(GROCERIES_SESSION_ID, {
    ...base,
    messages: [
      textMessage("msg_fx_gro_1", now - 3 * HOUR, "user", "Add oat milk and two lemons to the list."),
      textMessage("msg_fx_gro_2", now - 3 * HOUR + MIN, "assistant", "Added oat milk and two lemons."),
    ],
    pending: [],
  });
  transport.timelines.set(PACKING_SESSION_ID, { ...base, messages: [], pending: [] });
  const main = transport.timelines.get(MAIN_SESSION_ID);
  if (main) transport.timelines.set(MAIN_SESSION_ID, { ...main, messages: mainMessages(now) });
  transport.data.files[`${AGENT_DIRECTORY}/shopping-list.md`] = "- Oat milk\n- Two lemons\n";
}
