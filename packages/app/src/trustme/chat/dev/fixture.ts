// The agent page's fixture: Harbor Assistant's folder with its main chat (a short exchange, a split-cost widget, an email to send
// waiting on the person's approval)
// and two extra chats, one with a reply and one where the agent draws a picture and shows it (show_image); the folder's other core fixture sessions get household titles, and its two archived
// ones are past chats (a closed chat and an imported "Earlier history"). Pure data over the fixture core; the dev entry and
// the screens tests share it.
import type { SessionInfo } from "../../../core";
import { FOLDERS, fixtureIds, type FakeTransport } from "../../../core/fixtures";
import { gradientPng } from "../../../features/timeline/dev/png";
import { PACKING_SESSION_ID, PICTURE_CAPTION, PICTURE_FILE, PICTURE_PART_ID, PICTURE_REPLY, PICTURE_SIZE } from "./picture-chat";

export { PACKING_SESSION_ID };

type Timeline = NonNullable<ReturnType<FakeTransport["timelines"]["get"]>>;
import type { MessageInfo } from "../../../core/types";

export const AGENT_DIRECTORY = FOLDERS.harbor;
export const MAIN_SESSION_ID = fixtureIds.needsPermission;
export const GROCERIES_SESSION_ID = "ses_fx_chat_groceries";
/** The folder's past chats: the core fixture's archived Harbor sessions, the latest first. */
export const PAST_CHAT_ID = fixtureIds.archivedFailed;
export const EARLIER_HISTORY_ID = fixtureIds.archivedDone;

const svgUri = (width: number, height: number, body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`)}`;

export function avatar(fill: string, letter: string): string {
  return svgUri(
    64,
    64,
    `<rect width="64" height="64" rx="32" fill="${fill}"/><text x="32" y="42" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="700" fill="#ffffff">${letter}</text>`,
  );
}

export function signalIcon(): string {
  return svgUri(
    64,
    64,
    '<rect width="64" height="64" rx="16" fill="#4c1d95"/><path d="M10 32h10l6-16 10 32 8-22 6 10h14" fill="none" stroke="#ffffff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
  );
}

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
    tokens: { input: 1200, output: 180, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: at, firstToken: at + 400, completed: at + 3000 },
    finish: "stop",
  } as MessageInfo;
}

/** The split-cost widget's part id: its timeline card is `genui-widget-<id>`. */
export const SPLIT_WIDGET_PART_ID = "w_fx_split";
export const SEND_MESSAGE_ID = "msg_fx_main_5";
export const SEND_PART_ID = "call_fx_send";
const SEND_TO = "sam@example.test";
const SPLIT_WIDGET_HTML = "<h3>Dinner split</h3><p>Bill <b>$42</b> with the tip in, three ways: <b>$14</b> each.</p>";

/** The main chat's conversation: a household question and its answers (Sam asked the first), a split-cost widget, then the open permission. */
export function mainMessages(now: number): MessageInfo[] {
  const at = now - 2 * HOUR;
  const answer = at + 5 * MIN;
  return [
    textMessage("msg_fx_main_1", at, "user", "What is on for the weekend? Keep it short.", "sam"),
    textMessage("msg_fx_main_2", at + MIN, "assistant", "Two errands and one trip. Tick what is done."),
    { id: "msg_fx_main_2_idle", type: "idle", outcome: "succeeded", time: { created: at + 2 * MIN } } as MessageInfo,
    textMessage("msg_fx_main_3", at + 4 * MIN, "user", "Can you split the dinner bill three ways and email Sam his share?"),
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
      tokens: { input: 1200, output: 180, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: answer, firstToken: answer + 400, completed: answer + 3000 },
      finish: "tool-calls",
    } as MessageInfo,
    // The send waits on the person's approval (installHouseholdApproval), so this step and its turn are still open.
    {
      id: SEND_MESSAGE_ID,
      type: "assistant",
      agent: "build",
      model: { providerID: "claude-agent", id: "claude-sonnet-5-5" },
      content: [
        {
          type: "tool",
          id: SEND_PART_ID,
          name: "gmail_send_message",
          state: {
            status: "running",
            input: { to: [SEND_TO], subject: "Dinner split", body: "Hi Sam, dinner came to $42 with the tip in, so your share is $14." },
            metadata: {},
          },
          time: { created: answer + 3500, ran: answer + 3700 },
        },
      ],
      cost: 0.01,
      tokens: { input: 1400, output: 90, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: answer + 3500, firstToken: answer + 3600 },
    } as MessageInfo,
  ];
}

/**
 * The Packing chat as OpenCode 2.5.1 records it: a picture asked for, generate_image queued as a background job, the job's
 * finished notice (the row that names the saved file), show_image, and a reply with no path in it.
 */
export function pictureMessages(now: number): MessageInfo[] {
  const at = now - 5 * HOUR;
  const asked = at + 2000;
  const done = at + 25_000;
  const path = `${AGENT_DIRECTORY}/images/${PICTURE_FILE}`;
  const png = gradientPng(PICTURE_SIZE.width, PICTURE_SIZE.height, [70, 140, 60], [235, 205, 70]);
  const assistant = (id: string, created: number, content: unknown[], finish: string) =>
    ({
      id,
      type: "assistant",
      agent: "build",
      model: { providerID: "claude-agent", id: "claude-sonnet-5-5" },
      content,
      cost: 0.01,
      tokens: { input: 1300, output: 80, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created, firstToken: created + 400, completed: created + 1500 },
      finish,
    }) as MessageInfo;
  return [
    textMessage("msg_fx_pic_1", at, "user", "Draw a daisy for the packing list, please."),
    assistant(
      "msg_fx_pic_2",
      asked,
      [
        { type: "text", text: "I've started drawing a daisy. It will appear here when it's done." },
        {
          type: "tool",
          id: "call_fx_generate",
          name: "generate_image",
          state: {
            status: "completed",
            input: { prompt: "A white daisy with a yellow middle, a small sticker" },
            content: [{ type: "text", text: "Image generation started in the background." }],
            metadata: { jobID: "job_fx_daisy" },
          },
          time: { created: asked + 300, ran: asked + 400, completed: asked + 500 },
        },
      ],
      "stop",
    ),
    { id: "msg_fx_pic_2_idle", type: "idle", outcome: "succeeded", time: { created: asked + 2000 } } as MessageInfo,
    {
      id: "msg_fx_pic_wake",
      type: "synthetic",
      text: `<background-result kind="image" id="job_fx_daisy" state="completed">\nImage request finished. Saved image: ${path} (aigateway/mai-image-2.7).\nUse the read tool on this path to view the image.\n</background-result>`,
      metadata: { source: "generate_image", jobID: "job_fx_daisy", state: "completed", path },
      time: { created: done },
    } as MessageInfo,
    assistant(
      "msg_fx_pic_3",
      done + 1000,
      [
        {
          type: "tool",
          id: PICTURE_PART_ID,
          name: "show_image",
          state: {
            status: "completed",
            input: { paths: [`images/${PICTURE_FILE}`], caption: PICTURE_CAPTION },
            content: [
              { type: "text", text: `The household sees the picture in the chat now (images/${PICTURE_FILE}).` },
              { type: "file", uri: `data:image/png;base64,${png}`, mime: "image/png", name: PICTURE_FILE },
            ],
            metadata: { images: [{ path: `images/${PICTURE_FILE}`, mime: "image/png", ...PICTURE_SIZE }], caption: PICTURE_CAPTION },
          },
          time: { created: done + 1200, ran: done + 1300, completed: done + 1400 },
        },
      ],
      "tool-calls",
    ),
    textMessage("msg_fx_pic_4", done + 3000, "assistant", PICTURE_REPLY),
    { id: "msg_fx_pic_idle", type: "idle", outcome: "succeeded", time: { created: done + 6000 } } as MessageInfo,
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
/**
 * Swaps the core fixture's coding approval on the main chat for the one a household agent raises: the Gmail send tool's
 * request (trustme/opencode-plugin/src/google/tools.ts) as OpenCode builds it, with the action, the recipients and the
 * tool call, and no save pattern or message (the tool passes none and no hook adds one), so the card offers Deny and Accept.
 */
export function installHouseholdApproval(transport: FakeTransport): void {
  const index = transport.permissions.findIndex((entry) => entry.sessionID === MAIN_SESSION_ID);
  if (index < 0) throw new Error("The fixture has no approval on the main chat.");
  transport.permissions[index] = {
    id: transport.permissions[index]!.id,
    sessionID: MAIN_SESSION_ID,
    action: "gmail_send_message",
    resources: [SEND_TO],
    source: { type: "tool", messageID: SEND_MESSAGE_ID, id: SEND_PART_ID },
  };
}

const day = (at: number) => new Date(at).toLocaleDateString("en", { month: "short", day: "numeric" });

/** Retitles the folder's archived sessions as past chats and gives each a short conversation. */
function installPastChats(transport: FakeTransport, base: Timeline): void {
  const past = [
    { id: PAST_CHAT_ID, title: () => "Plan the birthday party", question: "Can you book the bowling lanes for Saturday?", answer: "Booked two lanes for Saturday at 3." },
    {
      id: EARLIER_HISTORY_ID,
      title: (session: SessionInfo) => "Earlier history · " + day(session.time.created) + " – " + day(session.time.updated),
      question: "Remind me what the plumber said.",
      answer: "He comes back on Tuesday to swap the valve.",
    },
  ];
  for (const entry of past) {
    const session = transport.archived.get(entry.id);
    if (!session || session.location?.directory !== AGENT_DIRECTORY) throw new Error("The fixture has no archived chat " + entry.id);
    const renamed = { ...session, title: entry.title(session) };
    transport.archived.set(entry.id, renamed);
    const at = session.time.created;
    transport.timelines.set(entry.id, {
      ...base,
      info: renamed,
      messages: [textMessage(entry.id + "_1", at, "user", entry.question), textMessage(entry.id + "_2", at + MIN, "assistant", entry.answer)],
      pending: [],
    });
  }
}

export function installAgentFixture(transport: FakeTransport, now: number): void {
  installHouseholdApproval(transport);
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
  installPastChats(transport, base);
  transport.timelines.set(GROCERIES_SESSION_ID, {
    ...base,
    messages: [
      textMessage("msg_fx_gro_1", now - 3 * HOUR, "user", "Add oat milk and two lemons to the list."),
      textMessage("msg_fx_gro_2", now - 3 * HOUR + MIN, "assistant", "Added oat milk and two lemons."),
    ],
    pending: [],
  });
  transport.timelines.set(PACKING_SESSION_ID, { ...base, messages: pictureMessages(now), pending: [] });
  // The permission fixture has no timeline of its own (data.messages lacks it), so the main chat's timeline is made here.
  // The chat waits on its permission inside its last turn: that turn has no idle message yet, so the timeline shows the
  // loader under it, as a live chat does. Earlier turns end with their idle message.
  const main = transport.timelines.get(MAIN_SESSION_ID);
  transport.timelines.set(MAIN_SESSION_ID, { messages: mainMessages(now), pending: main?.pending ?? [], info: transport.sessions.get(MAIN_SESSION_ID) });
  transport.active.delete(MAIN_SESSION_ID);
  transport.data.files[`${AGENT_DIRECTORY}/shopping-list.md`] = "- Oat milk\n- Two lemons\n";
}
