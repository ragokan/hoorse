// The agent page's fixture: Harbor Assistant's folder with its main chat (a short exchange, a split-cost widget, a permission card pending)
// and two extra chats, one with a reply; the folder's other core fixture sessions get household titles. Pure data over the
// fixture core; the dev entry and the screens tests share it.
import type { SessionInfo } from "../../../core";
import { FOLDERS, fixtureIds, type FakeTransport } from "../../../core/fixtures";
import type { MessageInfo } from "../../../core/types";

export const AGENT_DIRECTORY = FOLDERS.harbor;
export const MAIN_SESSION_ID = fixtureIds.needsPermission;
export const GROCERIES_SESSION_ID = "ses_fx_chat_groceries";
export const PACKING_SESSION_ID = "ses_fx_chat_packing";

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

/** The split-cost widget's part id: its timeline card is `genui-widget-<id>`. */
export const SPLIT_WIDGET_PART_ID = "w_fx_split";
const SPLIT_WIDGET_HTML = "<h3>Dinner split</h3><p>Bill <b>$42</b> with the tip in, three ways: <b>$14</b> each.</p>";

/** The main chat's conversation: a household question and its answers (Sam asked the first), a split-cost widget, then the open permission. */
export function mainMessages(now: number): MessageInfo[] {
  const at = now - 2 * HOUR;
  const answer = at + 5 * MIN;
  return [
    textMessage("msg_fx_main_1", at, "user", "What is on for the weekend? Keep it short.", "sam"),
    textMessage("msg_fx_main_2", at + MIN, "assistant", "Two errands and one trip. Tick what is done."),
    { id: "msg_fx_main_2_idle", type: "idle", outcome: "succeeded", time: { created: at + 2 * MIN } } as MessageInfo,
    textMessage("msg_fx_main_3", at + 4 * MIN, "user", "Can you split the dinner bill three ways?"),
    {
      id: "msg_fx_main_4",
      type: "assistant",
      agent: "build",
      model: { providerID: "claude-agent", id: "claude-sonnet-5-5" },
      content: [
        { type: "text", text: "Three ways it is 14 each, with the tip in." },
        {
          type: "tool",
          id: SPLIT_WIDGET_PART_ID,
          name: "show_widget",
          state: { status: "completed", input: { title: "Dinner split", html: SPLIT_WIDGET_HTML }, content: [{ type: "text", text: "ok" }], metadata: {} },
          time: { created: answer, ran: answer + 100, completed: answer + 200 },
        },
      ],
      cost: 0.02,
      tokens: { input: 1200, output: 180 },
      time: { created: answer, firstToken: answer + 400, completed: answer + 3000 },
      finish: "stop",
    } as MessageInfo,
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

/** Installs the agent's folder into a fake transport: the two extra chats, the main chat's conversation and the shopping list. */
export function installAgentFixture(transport: FakeTransport, now: number): void {
  const groceries = chatSession(GROCERIES_SESSION_ID, "Weekend groceries", now - 3 * HOUR, now - 20 * MIN);
  const packing = chatSession(PACKING_SESSION_ID, "Packing list", now - 26 * HOUR, now - 5 * HOUR);
  for (const session of [groceries, packing]) {
    transport.sessions.set(session.id, session);
    transport.data.sessions.push(session);
  }
  // The folder's other chats are the core fixture's coding sessions: household titles, so the tabs read as this agent's.
  const titles = ["Birthday gift ideas", "Fix the garden tap", "Book the dentist", "School run rota"];
  const own = new Set([MAIN_SESSION_ID, GROCERIES_SESSION_ID, PACKING_SESSION_ID]);
  let next = 0;
  for (const [index, session] of transport.data.sessions.entries()) {
    if (session.location?.directory !== AGENT_DIRECTORY || session.parentID || own.has(session.id)) continue;
    const renamed = { ...session, title: titles[next++ % titles.length]! };
    transport.data.sessions[index] = renamed;
    transport.sessions.set(session.id, renamed);
    const timeline = transport.timelines.get(session.id);
    if (timeline) transport.timelines.set(session.id, { ...timeline, info: renamed });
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
  // The permission fixture has no timeline of its own (data.messages lacks it), so the main chat's timeline is made here.
  // The chat waits on its permission inside its last turn: that turn has no idle message yet, so the timeline shows the
  // loader under it, as a live chat does. Earlier turns end with their idle message.
  const main = transport.timelines.get(MAIN_SESSION_ID);
  transport.timelines.set(MAIN_SESSION_ID, { messages: mainMessages(now), pending: main?.pending ?? [], info: transport.sessions.get(MAIN_SESSION_ID) });
  transport.active.delete(MAIN_SESSION_ID);
  transport.data.files[`${AGENT_DIRECTORY}/shopping-list.md`] = "- Oat milk\n- Two lemons\n";
}
