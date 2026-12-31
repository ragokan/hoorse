// The household the request and chat tests and the pictures share: six agents as the "Tidied" design has them, with fixture
// people and addresses only. Post waits to send an email, House to add an event, Trips asks a question, Kitchen has finished,
// Study works and Garden rests. `scenario` swaps in the edge cases (household scenarios below).
import type { MessageInfo } from "../../../core/types";
import type { FormInfo, PermissionRequest, SessionInfo } from "../../../core";
import { fixtureTodoTurn } from "../../../core/fixtures/data";
import { fixtureIds, type FakeTransport } from "../../../core/fixtures";
import type { AgentView } from "../../agents/types";

/**
 * "default"; "none" nobody waits; "one" one agent; "many" fourteen; "long" a long Turkish name and a long email to ten
 * people; "odd" a tool nobody wrote words for (Post) and an email that can't be read (House); "draft" a Gmail draft to send;
 * "shell" a command OpenCode offers to remember (Allow always); "tasks" Kitchen works through a task list; "rich" a reply
 * with a formatted version of its own (Post) and an event for another calendar and time zone (House); "inner" Post's request
 * is a subagent's, in a turn Sam started, and House's an extra chat's; "deep" Post's turn is longer than the app reads.
 */
export type HouseholdScenario = "default" | "none" | "one" | "many" | "long" | "odd" | "draft" | "shell" | "tasks" | "rich" | "inner" | "deep";
/** The sessions of "inner" that hold the requests. */
export const INNER = { post: "ses_fx_inner_post", house: "ses_fx_inner_house" } as const;

export const SESSIONS = {
  post: fixtureIds.needsPermission,
  trips: fixtureIds.needsAnswer,
  house: fixtureIds.readyToReview,
  kitchen: fixtureIds.idle,
  study: fixtureIds.working,
  garden: fixtureIds.notes,
} as const;
export const folderOf = (name: string) => "/agents/" + name;
export const EMAIL_REQUEST = "per_fx_email";
export const EVENT_REQUEST = "per_fx_event";
export const TRAIN_FORM = "frm_fx_train";
export const MY_ADDRESS = "alex@example.test";

const MIN = 60_000;
type Tool = { id: string; name: string; input: Record<string, unknown>; done?: boolean };

const user = (id: string, at: number, text: string, author = "alex") =>
  ({ id, type: "user", text, time: { created: at }, metadata: { trustme: { author } } }) as unknown as MessageInfo;
const idle = (id: string, at: number) => ({ id, type: "idle", outcome: "succeeded", time: { created: at } }) as unknown as MessageInfo;

function assistant(id: string, at: number, text: string, tools: readonly Tool[] = [], open = false): MessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "claude-agent", id: "claude-sonnet-5-5" },
    content: [
      ...(text ? [{ type: "text", text }] : []),
      ...tools.map((tool) => ({
        type: "tool",
        id: tool.id,
        name: tool.name,
        state: tool.done
          ? { status: "completed", input: tool.input, content: [{ type: "text", text: "ok" }], metadata: {} }
          : { status: "running", input: tool.input, metadata: {} },
        time: { created: at, ran: at + 100, ...(tool.done ? { completed: at + 900 } : {}) },
      })),
    ],
    cost: 0.01,
    tokens: { input: 900, output: 120, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: at, firstToken: at + 200, ...(open ? {} : { completed: at + 2000 }) },
    ...(open ? {} : { finish: tools.length ? "tool-calls" : "stop" }),
  } as unknown as MessageInfo;
}

const EMAIL = {
  to: ["jo@example.test", "priya@example.test"],
  subject: "Friday dinner",
  body: "Hi both,\n\nFriday came to $126 with the tip, so it's $42 each. Send it whenever suits you.\n\nAlex",
};
const TEN = ["jo", "priya", "mina", "omar", "lena", "tariq", "ines", "pavel", "yuki", "rosa"].map((name) => name + "@example.test");
const LONG_EMAIL = {
  to: TEN.slice(0, 7),
  cc: TEN.slice(7, 9),
  bcc: TEN.slice(9),
  subject: "Summer house: who sleeps where, what to bring and how we split the costs",
  body: Array.from({ length: 9 }, (_, index) => `${index + 1}. We arrive on Saturday at three and the keys are with the neighbour. Please say by Wednesday which nights you stay, so that the rooms and the shopping can be planned for everybody.`).join("\n\n"),
};
const RICH_EMAIL = {
  ...EMAIL,
  htmlBody: '<head><title>Your share</title></head><body background="https://track.example.test/open.png"><p>Hi both,</p><p>Friday came to $126. <a href="https://pay.example.test/42">Pay your $42 here</a>.</p><p>Alex</p></body>',
  replyToMessageId: "18f2c0a77b1e",
};
/** Local wall-clock times on a day of this year or the next, as the agent writes them (RFC 3339 without a zone, and `timeZone`). */
const EVENT = {
  summary: "Boiler service",
  startTime: "2027-01-07T14:00:00",
  endTime: "2027-01-07T16:00:00",
  location: "Home",
  description: "Someone has to be in. The engineer calls 30 minutes ahead.",
  attendees: ["sam@example.test"],
};

const TRAIN: FormInfo = {
  id: TRAIN_FORM,
  sessionID: SESSIONS.trips,
  title: "Train",
  metadata: { kind: "question" },
  fields: [
    {
      key: "q0",
      type: "string",
      title: "Train",
      description: "Which train should I plan around?",
      options: [
        { value: "early", label: "The 08:14", description: "Arrives 11:02. $38 each, one change." },
        { value: "late", label: "The 10:40", description: "Arrives 13:05. $52 each, direct." },
      ],
      custom: true,
    },
  ],
} as FormInfo;

interface Request {
  tool: Tool;
  permission: Pick<PermissionRequest, "resources"> & Partial<PermissionRequest>;
}
function postRequest(scenario: HouseholdScenario): Request {
  if (scenario === "odd") return { tool: { id: "call_post", name: "garage_open_door", input: { door: "left", minutes: 5 } }, permission: { resources: ["left"] } };
  if (scenario === "draft") return { tool: { id: "call_post", name: "gmail_send_draft", input: { draftId: "r-5150" } }, permission: { resources: ["r-5150"] } };
  if (scenario === "shell")
    return { tool: { id: "call_post", name: "shell", input: { command: "ls files" } }, permission: { resources: ["ls files"], save: ["ls *"] } };
  const input = scenario === "long" ? LONG_EMAIL : scenario === "rich" ? RICH_EMAIL : EMAIL;
  return { tool: { id: "call_post", name: "gmail_send_message", input }, permission: { resources: scenario === "long" ? TEN : EMAIL.to } };
}

function conversations(now: number, scenario: HouseholdScenario): Record<keyof typeof SESSIONS, MessageInfo[]> {
  const waits = scenario !== "none" && scenario !== "one" && scenario !== "many";
  const post = postRequest(scenario);
  const houseInput = scenario === "odd" ? { recipient: "sam", text: "?" } : scenario === "rich" ? { ...EVENT, calendarId: "allotment@example.test", timeZone: "Pacific/Kiritimati" } : EVENT;
  return {
    post: [
      user("msg_post_1", now - 9 * MIN, "Can you work out Friday’s dinner and email Jo and Priya their share?"),
      assistant("msg_post_2", now - 8 * MIN, "", [
        { id: "call_post_a", name: "gmail_search_threads", input: { query: "receipt friday" }, done: true },
        { id: "call_post_b", name: "gmail_read_thread", input: { threadId: "t1" }, done: true },
      ]),
      assistant("msg_post_3", now - 7 * MIN, "It’s $126 with the tip, so $42 each. Here’s the email. I’ll send it once you say so."),
      ...(scenario === "deep" ? Array.from({ length: 60 }, (_, index) => assistant("msg_post_3_" + index, now - 7 * MIN + index * 500, "", [{ id: "call_post_deep_" + index, name: "read", input: { filePath: "receipts.md" }, done: true }])) : []),
      ...(waits ? [assistant("msg_post_4", now - 6 * MIN, "", [post.tool], true)] : [idle("msg_post_idle", now - 6 * MIN)]),
    ],
    house: [
      user("msg_house_1", now - 34 * MIN, "The boiler people can come on the 7th, two to four.", "sam"),
      assistant("msg_house_2", now - 33 * MIN, "That works for both of you. I’ll add it once somebody says yes."),
      ...(waits ? [assistant("msg_house_3", now - 32 * MIN, "", [{ id: "call_house", name: scenario === "odd" ? "gmail_send_message" : "calendar_create_event", input: houseInput }], true)] : [idle("msg_house_idle", now - 32 * MIN)]),
    ],
    trips: [
      user("msg_trips_1", now - 16 * MIN, "Plan the weekend in the hills for the three of us."),
      assistant("msg_trips_2", now - 14 * MIN, "There are two good trains on Saturday.", [], waits),
      ...(waits ? [] : [idle("msg_trips_idle", now - 13 * MIN)]),
    ],
    kitchen: [
      user("msg_kitchen_1", now - 50 * MIN, "Plan dinners to Sunday, please."),
      assistant("msg_kitchen_2", now - 41 * MIN, "Dinners are planned to Sunday and the shopping list is ready."),
      ...(scenario === "tasks"
        ? fixtureTodoTurn(now - 41 * MIN, [
            { content: "Look at what is in the fridge", status: "completed" },
            { content: "Plan five dinners", status: "in_progress" },
            { content: "Write the shopping list", status: "pending" },
          ])
        : []),
      idle("msg_kitchen_idle", now - 41 * MIN),
    ],
    study: [
      user("msg_study_1", now - 4 * MIN, "Can you show me question 6 again?", "noor"),
      assistant("msg_study_2", now - 3 * MIN, "Let’s draw it first.", [{ id: "call_study_a", name: "read", input: { filePath: "maths.md" }, done: true }]),
      ...(scenario === "one" ? [idle("msg_study_idle", now - 2 * MIN)] : [assistant("msg_study_3", now - 2 * MIN, "", [{ id: "call_study_b", name: "generate_image", input: { prompt: "A right-angled triangle for question 6" } }], true)]),
    ],
    garden: [
      user("msg_garden_1", now - 4 * 24 * 60 * MIN - 5 * MIN, "Anything to water this week?"),
      assistant("msg_garden_2", now - 4 * 24 * 60 * MIN, "Nothing to water until the frost is over."),
      idle("msg_garden_idle", now - 4 * 24 * 60 * MIN),
    ],
  };
}

const NAMES = ["Money", "Fitness", "Kiler Düzeni ve Haftalık Yemek Planı Hazırlama Yardımcısı", "Cars", "Music", "Letters", "Pets", "Birthdays"];

export function householdAgents(now: number, scenario: HouseholdScenario): AgentView[] {
  const waits = scenario !== "none" && scenario !== "one" && scenario !== "many";
  const row = (key: keyof typeof SESSIONS, name: string, color: string, sharedWith: string[], ago: number, text: string, activity: Partial<AgentView["activity"]> = {}): AgentView => ({
    directory: folderOf(key),
    name,
    icon: { color },
    owner: "alex",
    sharedWith,
    mainSessionId: SESSIONS[key],
    activity: { running: false, needsYou: 0, unread: 0, lastMessage: { text, time: now - ago * MIN, role: "assistant" }, ...activity },
  });
  const waiting = waits ? { needsYou: 1 } : {};
  const agents = [
    row("post", scenario === "long" ? "Posta Kutusu ve Aile Takvimi Düzenleme Yardımcısı" : "Post", "#6f9bd8", [], 0, "It’s $126 with the tip, so $42 each. Here’s the email. I’ll send it once you say so.", waiting),
    row("trips", "Trips", "#a58bd8", ["sam", "noor"], 14, "There are two good trains on Saturday.", waiting),
    row("house", "House", "#62aba4", ["sam"], 32, "That works for both of you. I’ll add it once somebody says yes.", waiting),
    row("kitchen", "Kitchen", "#d38b5d", ["sam", "noor"], 41, "Dinners are planned to Sunday and the shopping list is ready.", scenario === "none" ? {} : { unread: 1 }),
    row("study", "Study", "#f2a0d0", ["noor"], 2, "Let’s draw it first.", { running: scenario !== "one" }),
    row("garden", "Garden", "#4f9d58", ["sam", "noor"], 4 * 24 * 60, "Nothing to water until the frost is over."),
  ];
  if (scenario === "one") return agents.slice(3, 4);
  if (scenario !== "many") return agents;
  return [
    ...agents,
    ...NAMES.map((name, index) => ({
      directory: folderOf("more-" + index),
      name,
      icon: { color: ["#e8590c", "#2f9e44", "#1971c2", "#6741d9"][index % 4]! },
      owner: "alex",
      sharedWith: [],
      activity: { running: false, needsYou: 0, unread: 0, lastMessage: { text: "I wrote it into the plan for next week and put the two open questions at the end.", time: now - (index + 1) * 190 * MIN, role: "assistant" as const } },
    })),
  ];
}

/** Puts the household's conversations, requests and question in place of the core fixture's coding ones. */
export function installHousehold(transport: FakeTransport, now: number, scenario: HouseholdScenario): void {
  const waits = scenario !== "none" && scenario !== "one" && scenario !== "many";
  const talks = conversations(now, scenario);
  const base = transport.timelines.get(fixtureIds.idle);
  if (!base) throw new Error("The fixture has no timeline to copy.");
  transport.permissions = [];
  transport.forms = [];
  for (const [key, id] of Object.entries(SESSIONS) as [keyof typeof SESSIONS, string][]) {
    const at = transport.data.sessions.findIndex((session) => session.id === id);
    if (at < 0) throw new Error("The fixture has no session " + id);
    const messages = talks[key];
    const last = messages.at(-1)!.time!.created;
    const info: SessionInfo = { ...transport.data.sessions[at]!, title: key, location: { directory: folderOf(key) }, time: { created: messages[0]!.time!.created, updated: last, idle: last, viewed: last } };
    transport.data.sessions[at] = info;
    transport.sessions.set(id, info);
    transport.timelines.set(id, { ...base, info, messages, pending: [] });
    transport.active.delete(id);
  }
  const chat = (id: string, title: string): void => {
    const info: SessionInfo = { ...transport.sessions.get(SESSIONS.post)!, id, title, time: { created: now - 90 * MIN, updated: now - 80 * MIN, idle: now - 80 * MIN, viewed: now - 80 * MIN } };
    transport.data.sessions.push(info);
    transport.sessions.set(id, info);
    transport.timelines.set(id, { ...base, info, messages: [user(id + "_1", now - 90 * MIN, "Which bills came this month?"), assistant(id + "_2", now - 80 * MIN, "Three: power, water and the phone.")], pending: [] });
  };
  chat("ses_fx_bills", "Bills by email");
  if (scenario !== "one") transport.active.add(SESSIONS.study);
  if (!waits) return;
  for (const id of [SESSIONS.post, SESSIONS.house, SESSIONS.trips]) transport.active.add(id);
  const post = postRequest(scenario);
  transport.permissions = [
    { id: EMAIL_REQUEST, sessionID: SESSIONS.post, action: post.tool.name, source: { type: "tool", messageID: "msg_post_4", id: post.tool.id }, ...post.permission } as PermissionRequest,
    {
      id: EVENT_REQUEST,
      sessionID: SESSIONS.house,
      action: scenario === "odd" ? "gmail_send_message" : "calendar_create_event",
      resources: [scenario === "odd" ? "sam@example.test" : EVENT.summary],
      source: { type: "tool", messageID: "msg_house_3", id: "call_house" },
    } as PermissionRequest,
  ];
  transport.forms = [TRAIN];
  if (scenario !== "inner") return;
  // The last message, with its call, moves to a session of its own: a subagent of Post's chat, and an extra chat of House's.
  for (const key of ["post", "house"] as const) {
    const from = transport.timelines.get(SESSIONS[key])!;
    const id = INNER[key];
    const info: SessionInfo = { ...from.info!, id, title: key + " inner", ...(key === "post" ? { parentID: SESSIONS.post } : {}) };
    const call = from.messages.at(-1)!;
    const started = key === "post" ? ({ ...user("msg_inner_1", now - 7 * MIN, "Send the email."), metadata: {} } as MessageInfo) : user("msg_inner_2", now - 34 * MIN, "Put it in the calendar.", "noor");
    transport.data.sessions.push(info);
    transport.sessions.set(id, info);
    transport.timelines.set(id, { ...base, info, messages: [started, call], pending: [] });
    transport.timelines.set(SESSIONS[key], { ...from, messages: from.messages.slice(0, -1).map((message) => (key === "post" && message.type === "user" ? { ...message, metadata: { trustme: { author: "sam" } } } : message)) });
    transport.active.add(id);
    const held = transport.permissions.find((entry) => entry.sessionID === SESSIONS[key])!;
    held.sessionID = id;
  }
}