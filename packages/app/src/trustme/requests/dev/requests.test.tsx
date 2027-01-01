// Headless tests of the household app (./Entry.tsx): the requests in a chat and on the Dashboard, each answered once and by a
// real press only, and what a household chat leaves out.
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { EMAIL_REQUEST, EVENT_REQUEST, INNER, SESSIONS, TRAIN_FORM, type HouseholdScenario } from "./household";

const ENTRY = "./Entry.tsx";
const MAC = { platform: "macos" as const, width: 1200, height: 900 };
const PHONE = { platform: "android" as const, width: 393, height: 852 };
const at = (route: object, scenario: HouseholdScenario = "default", window: typeof MAC | typeof PHONE = MAC) => ({
  ...window,
  storage: { "@hoorse:app/last-route": JSON.stringify(route), "@hoorse:dev/trustme-household": scenario },
});
const chat = (who: keyof typeof SESSIONS) => ({ kind: "session", hostId: "local", sessionId: SESSIONS[who] });
const HOME = { kind: "dashboard" };
const replies = (app: App) => JSON.parse(app.storage()["@hoorse:dev/trustme-replies"] ?? "[]") as Record<string, unknown>[];
const textOf = (app: App, target: string) => app.texts(target).join("");
/** A card takes a press once it has stood still for a moment. */
const settle = (app: App) => app.wait(700);
const card = (id: string) => "id:trustme-request-" + id;
const YES = "id:trustme-request-yes";
const NO = "id:trustme-request-no";

await warmUp(ENTRY, at(HOME));

test("a chat's email request shows who gets it and what it says, and a yes is sent once", async () => {
  using app = await open(ENTRY, at(chat("post")));
  await app.waitFor("id:trustme-request-email");
  for (const text of ["Send this email?", "Jo", "jo@example.test", "Priya", "priya@example.test", "You", "alex@example.test", "Friday dinner", "Hi both,", "Don’t send", "Send email"]) {
    expect(app.texts()).toContain(text);
  }
  expect(app.texts()).toContain("If you say yes, Post sends it from your address to Jo and Priya.");
  // Two equal answers; nothing to remember, so no third.
  expect(app.layout(YES)!.width).toBe(app.layout(NO)!.width);
  expect(app.shows("id:trustme-request-always")).toBe(false);
  // It stands over the message field.
  expect(app.layout(card(EMAIL_REQUEST))!.y).toBeLessThan(app.layout("id:message-input")!.y);
  await settle(app);
  await app.press(YES);
  await app.waitFor(card(EMAIL_REQUEST), { state: "gone" });
  expect(replies(app)).toEqual([{ requestID: EMAIL_REQUEST, decision: "once" }]);
});

test("a press meant for a request that has left does not answer the one that took its place, and Enter approves nothing", async () => {
  using app = await open(ENTRY, at(chat("post"), "shell"));
  await app.waitFor("id:trustme-request-rows");
  await app.submit("id:message-input");
  await settle(app);
  await app.host.send("emit", { type: "permission.replied", data: { sessionID: SESSIONS.post, requestID: EMAIL_REQUEST, reply: "once" } });
  await app.host.send("emit", { type: "permission.asked", data: { id: "per_fx_next", sessionID: SESSIONS.post, action: "shell", resources: ["rm -r files"] } });
  await app.waitFor(card("per_fx_next"));
  await app.press(YES);
  await app.wait(200);
  expect(replies(app)).toEqual([]);
  // Once it has stood still, a press is meant for it.
  await settle(app);
  await app.press(YES);
  await app.waitUntil(() => replies(app).length === 1);
  expect(replies(app)).toEqual([{ requestID: "per_fx_next", decision: "once" }]);
});

test("on the Dashboard a list that shifts moves another card under the pointer: that press answers nothing", async () => {
  using app = await open(ENTRY, at(HOME));
  await app.waitFor(card(EVENT_REQUEST) + " >> " + YES);
  await settle(app);
  const before = app.layout(card(EVENT_REQUEST))!.y;
  await app.host.send("emit", { type: "permission.replied", data: { sessionID: SESSIONS.post, requestID: EMAIL_REQUEST, reply: "once" } });
  await app.waitFor(card(EMAIL_REQUEST), { state: "gone" });
  expect(app.layout(card(EVENT_REQUEST))!.y).toBeLessThan(before);
  await app.press(card(EVENT_REQUEST) + " >> " + YES);
  await app.wait(200);
  expect(replies(app)).toEqual([]);
  // A new request above pushes it down again.
  await settle(app);
  await app.host.send("emit", { type: "permission.asked", data: { id: "per_fx_above", sessionID: SESSIONS.post, action: "shell", resources: ["ls"] } });
  await app.waitFor(card("per_fx_above"));
  await app.press(card(EVENT_REQUEST) + " >> " + YES);
  await app.wait(200);
  expect(replies(app)).toEqual([]);
  await settle(app);
  await app.press(card(EVENT_REQUEST) + " >> " + YES);
  await app.waitUntil(() => replies(app).length === 1);
  expect(replies(app)).toEqual([{ requestID: EVENT_REQUEST, decision: "once" }]);
});

test("a formatted email shows its words, its links and pictures, and opens with exactly what is sent; a reply says so", async () => {
  using app = await open(ENTRY, at(chat("post"), "rich"));
  await app.waitFor("id:trustme-request-formatted");
  for (const text of ["Send this reply?", "https://pay.example.test/42", "https://track.example.test/open.png", "This answers an earlier email, which can’t be shown here. Its id is 18f2c0a77b1e."]) expect(app.texts()).toContain(text);
  expect(textOf(app, "id:trustme-request-formatted")).toContain("Your share");
  expect(textOf(app, "id:trustme-request-details")).toContain("replyToMessageId: 18f2c0a77b1e");
});

test("a plain email and an event offer exactly what is sent, and another calendar and clock are named", async () => {
  using app = await open(ENTRY, at(chat("post"), "rich"));
  await app.waitFor("id:trustme-agent-row-house");
  await app.press("id:trustme-agent-row-house");
  await app.waitFor("id:trustme-request-event");
  expect(app.texts()).toContain("If you say yes, it goes in the calendar allotment@example.test, using Sam’s Google account, with Sam as a guest.");
  expect(textOf(app, "id:trustme-agent-preview-house")).toMatch(/, Kiritimati time\?$/);
  await app.press("id:trustme-request-details-toggle");
  await app.waitFor("id:trustme-request-details");
  expect(textOf(app, "id:trustme-request-details")).toContain("calendarId: allotment@example.test");
  using plain = await open(ENTRY, at(chat("post")));
  await plain.waitFor("id:trustme-request-email");
  expect(plain.shows("id:trustme-request-details")).toBe(false);
  await plain.press("id:trustme-request-details-toggle");
  await plain.waitFor("id:trustme-request-details");
});

test("a subagent's and an extra chat's request open from their helper, and a subagent's names its parent's person", async () => {
  using app = await open(ENTRY, at(HOME, "inner"));
  await app.waitFor(card(EMAIL_REQUEST) + " >> id:trustme-request-then");
  expect(textOf(app, card(EMAIL_REQUEST) + " >> id:trustme-request-then")).toBe("If you say yes, Post sends it from Sam’s address to Jo and Priya.");
  // The subagent's card says who asks; the extra chat's has nobody else to name.
  expect(app.texts("id:trustme-request-by")).toEqual(["Asked by a helper working for Post."]);
  await app.press("id:trustme-agent-row-house");
  await app.waitFor("id:session-screen >> " + card(EVENT_REQUEST));
  expect((JSON.parse(app.storage()["@hoorse:app/last-route"]!) as { sessionId?: string }).sessionId).toBe(INNER.house);
  await app.press("id:trustme-sidebar-dashboard");
  await app.waitFor("id:trustme-waiting-open-post");
  await app.press("id:trustme-waiting-open-post");
  await app.waitFor("id:session-screen >> " + card(EMAIL_REQUEST));
  // A subagent asks in the chat it works for, with no side panel beside it.
  expect(app.count(card(EMAIL_REQUEST))).toBe(1);
  expect((JSON.parse(app.storage()["@hoorse:app/last-route"]!) as { sessionId?: string }).sessionId).toBe(SESSIONS.post);
});

test("a request that comes back under an id that was used shows its own content", async () => {
  using app = await open(ENTRY, at(HOME));
  await app.waitFor(card(EMAIL_REQUEST) + " >> id:trustme-request-email");
  for (const [sessionID, requestID] of [[SESSIONS.post, EMAIL_REQUEST], [SESSIONS.house, EVENT_REQUEST]]) await app.host.send("emit", { type: "permission.replied", data: { sessionID, requestID, reply: "once" } });
  await app.waitFor(card(EMAIL_REQUEST), { state: "gone" });
  await app.host.send("emit", { type: "permission.asked", data: { id: EMAIL_REQUEST, sessionID: SESSIONS.house, action: "calendar_create_event", resources: ["Boiler service"], source: { type: "tool", messageID: "msg_house_3", id: "call_house" } } });
  await app.waitFor(card(EMAIL_REQUEST) + " >> id:trustme-request-event");
  expect(app.shows("id:trustme-request-by")).toBe(false);
});

test("a turn longer than the app reads: the account is said not to be known", async () => {
  using app = await open(ENTRY, at(chat("post"), "deep"));
  await app.waitFor("id:trustme-request-then");
  expect(textOf(app, "id:trustme-request-then")).toBe("If you say yes, Post sends it to Jo and Priya. This app can’t tell whose Google account it uses.");
  expect(app.texts()).toContain("This app can’t tell");
});

test("on a phone a long request has one scroll, and its buttons come into view at its end", async () => {
  // The test driver's scroll takes seconds per screen, so each height has an email a little taller than its dock.
  for (const [height, scenario] of [[852, "rich"], [640, "default"]] as const) {
    using app = await open(ENTRY, at(chat("post"), scenario, { ...PHONE, height }));
    await app.waitFor("id:trustme-request-then");
    await app.wait(300);
    const over = app.layout(card(EMAIL_REQUEST))!.height - app.layout("id:session-requests")!.height;
    expect(over).toBeGreaterThan(0);
    await app.scroll("id:session-requests", over + 40);
    await app.wait(300);
    const dock = app.layout("id:session-requests")!;
    const yes = app.layout(YES)!;
    expect(yes.y).toBeGreaterThanOrEqual(dock.y);
    expect(yes.y + yes.height).toBeLessThanOrEqual(dock.y + dock.height + 1);
    expect(yes.y + yes.height).toBeLessThanOrEqual(app.layout("id:message-input")!.y);
    await settle(app);
    await app.press(YES);
    await app.waitUntil(() => replies(app).length === 1);
  }
});

const unread = (route: object) => {
  const options = at(route);
  return { ...options, storage: { ...options.storage, "@hoorse:dev/trustme-unread": "1" } };
};
/** How often the email's message was read. */
const reads = (app: App) => (JSON.parse(app.storage()["@hoorse:dev/trustme-reads"] ?? "{}") as Record<string, number>)["msg_post_4"] ?? 0;
const FAILED = "id:trustme-request-failed";

/** Post's chat, whose email could not be read, with its host away. */
async function away() {
  const app = await open(ENTRY, unread(chat("post")));
  await app.waitFor(FAILED);
  await app.host.send("link", "offline");
  await app.waitFor("text:You can answer when your host is back.");
  return app;
}

test("a request that could not be read is read again when the host is back: once, and without a flash", async () => {
  using app = await away();
  const before = reads(app);
  await app.host.send("reads", "hold");
  await app.host.send("link", "online");
  await app.waitUntil(() => reads(app) === before + 1);
  // While that read runs, nothing starts another and the card keeps its words.
  await app.host.send("stream", "resumed");
  await app.setLifecycle("background");
  await app.setLifecycle("active");
  await app.wait(300);
  expect([reads(app), app.count(FAILED), app.count("id:trustme-request-loading"), app.enabled(YES), app.enabled(NO)]).toEqual([before + 1, 1, 0, false, true]);
  // Try again shows that it runs, and waits for the same read.
  await app.press("id:trustme-request-retry");
  await app.waitFor("id:trustme-request-loading");
  expect(reads(app)).toBe(before + 1);
  await app.host.send("reads", "answer");
  await app.waitFor("id:trustme-request-email");
  await app.host.send("stream", "resumed");
  await app.wait(300);
  expect([reads(app), app.count(FAILED), app.enabled(YES)]).toEqual([before + 1, 0, true]);
});

test("coming back to the app, or its stream resuming, reads a failed request again; while that fails, Try again stays", async () => {
  for (const back of ["app", "stream"]) {
    using app = await open(ENTRY, unread(chat("post")));
    await app.waitFor(FAILED);
    const resume = async () => {
      if (back === "stream") return app.host.send("stream", "resumed");
      await app.setLifecycle("background");
      await app.setLifecycle("active");
    };
    const before = reads(app);
    await resume();
    await app.waitUntil(() => reads(app) === before + 1);
    await app.wait(300);
    expect([reads(app), app.count(FAILED), app.count("id:trustme-request-retry")]).toEqual([before + 1, 1, 1]);
    await app.host.send("reads", "answer");
    await resume();
    await app.waitFor("id:trustme-request-email");
    expect(reads(app)).toBe(before + 2);
  }
});

test("a request answered while the host was away is not read again", async () => {
  using app = await away();
  const before = reads(app);
  await app.host.send("reads", "answer");
  await app.host.send("answer-unseen", EMAIL_REQUEST);
  // This device still holds it when the host is back.
  expect(app.count(card(EMAIL_REQUEST))).toBe(1);
  await app.host.send("link", "online");
  await app.waitFor(card(EMAIL_REQUEST), { state: "gone" });
  await app.wait(500);
  expect(reads(app)).toBe(before);
  expect(replies(app)).toEqual([]);
});

test("a question can go without an answer, in those words", async () => {
  using app = await open(ENTRY, at(chat("trips")));
  await app.waitFor("id:trustme-question-skip");
  expect(app.texts()).toContain("Don’t answer");
  expect(app.texts().join()).not.toContain("Skip");
});

test("a request answered on another device leaves, and nothing is sent", async () => {
  using app = await open(ENTRY, at(chat("post")));
  await app.waitFor(card(EMAIL_REQUEST));
  await app.host.send("emit", { type: "permission.replied", data: { sessionID: SESSIONS.post, requestID: EMAIL_REQUEST, reply: "once" } });
  await app.waitFor(card(EMAIL_REQUEST), { state: "gone" });
  expect(replies(app)).toEqual([]);
});

test("a chat's event request shows the day, the times, the place, the notes and the guests, and can be refused", async () => {
  using app = await open(ENTRY, at(chat("house"), "default", PHONE));
  await app.waitFor("id:trustme-request-event");
  for (const text of ["Add this to the calendar?", "Boiler service", "Thursday", "7", "Home", "Someone has to be in. The engineer calls 30 minutes ahead.", "sam@example.test", "Don’t add", "Add to calendar"]) {
    expect(app.texts()).toContain(text);
  }
  // Sam wrote the message, so it is Sam's calendar.
  expect(app.texts()).toContain("If you say yes, it goes in Sam’s calendar, with Sam as a guest.");
  expect(app.layout(NO)!.height).toBeGreaterThanOrEqual(44);
  await settle(app);
  await app.press(NO);
  await app.waitFor(card(EVENT_REQUEST), { state: "gone" });
  expect(replies(app)).toEqual([{ requestID: EVENT_REQUEST, decision: "reject" }]);
});

test("another tool asks in plain words with its exact input a press away; an email that can't be read shows everything", async () => {
  using app = await open(ENTRY, at(chat("post"), "odd"));
  await app.waitFor("id:trustme-request-rows");
  expect(app.texts()).toContain("Do “garage open door”?");
  expect(app.shows("id:trustme-request-details")).toBe(false);
  await app.press("id:trustme-request-details-toggle");
  await app.waitFor("id:trustme-request-details");
  expect(textOf(app, "id:trustme-request-details")).toContain("garage_open_door\ndoor: left\nminutes: 5");
  await app.press("id:trustme-agent-row-house");
  await app.waitFor(card(EVENT_REQUEST));
  await app.waitFor("id:trustme-request-details");
  expect(textOf(app, "id:trustme-request-details")).toContain("recipient: sam\ntext: ?\nabout: sam@example.test");
});

test("Always allow stays where OpenCode offers it, under the two answers", async () => {
  using app = await open(ENTRY, at(chat("post"), "shell"));
  await app.waitFor("id:trustme-request-always");
  expect(app.texts()).toContain("It won’t ask again for ls *.");
  expect(app.layout("id:trustme-request-always")!.y).toBeGreaterThan(app.layout(YES)!.y);
  await settle(app);
  await app.press("id:trustme-request-always");
  await app.waitUntil(() => replies(app).length === 1);
  expect(replies(app)).toEqual([{ requestID: EMAIL_REQUEST, decision: "always" }]);
});

test("a question: a choice answers it at once, and so do the person's own words", async () => {
  {
    using app = await open(ENTRY, at(chat("trips")));
    await app.waitFor("id:trustme-question-" + TRAIN_FORM);
    expect(app.texts()).toContain("Which train should I plan around?");
    await settle(app);
    await app.press("id:trustme-question-choice-late");
    await app.waitFor("id:trustme-question-" + TRAIN_FORM, { state: "gone" });
    expect(replies(app)).toEqual([{ formID: TRAIN_FORM, answer: { q0: "late" } }]);
  }
  using app = await open(ENTRY, at(chat("trips")));
  await app.waitFor("id:trustme-question-own");
  await app.type("id:trustme-question-own", "The night bus");
  await app.press("id:trustme-question-send");
  await app.waitFor("id:trustme-question-" + TRAIN_FORM, { state: "gone" });
  expect(replies(app)).toEqual([{ formID: TRAIN_FORM, answer: { q0: "The night bus" } }]);
});

test("the Dashboard: the date, who needs what, and the same cards answered there", async () => {
  using app = await open(ENTRY, at(HOME));
  await app.waitFor("id:trustme-request-email");
  await app.waitFor("id:trustme-request-event");
  expect(textOf(app, "id:trustme-dashboard-summary")).toBe("Post, House and Trips need an answer from you. Kitchen has something to read.");
  expect(app.texts()).toContain("Three need you, nine can wait.");
  await settle(app);
  await app.press(card(EVENT_REQUEST) + " >> " + YES);
  await app.waitFor(card(EVENT_REQUEST), { state: "gone" });
  expect(replies(app)).toEqual([{ requestID: EVENT_REQUEST, decision: "once" }]);
  expect(app.shows(card(EMAIL_REQUEST))).toBe(true);
  await app.waitUntil(() => textOf(app, "id:trustme-dashboard-summary").startsWith("Post and Trips need an answer from you."));
});

test("nobody waits: the Dashboard says so", async () => {
  using app = await open(ENTRY, at(HOME, "none"));
  await app.waitFor("text:Nobody is waiting for you.");
  expect(app.shows("id:trustme-dashboard-waiting")).toBe(false);
  expect(app.shows("id:trustme-sidebar-dashboard-badge")).toBe(false);
});

test("the sidebar's line: what is asked, what is being done, else the last message", async () => {
  using app = await open(ENTRY, at(HOME));
  const line = (agent: string) => textOf(app, "id:trustme-agent-preview-" + agent);
  await app.waitUntil(() => line("post").startsWith("Send “Friday dinner”"));
  expect(line("post")).toBe("Send “Friday dinner” to Jo and Priya?");
  expect(line("trips")).toBe("Which train should I plan around?");
  expect(line("house")).toMatch(/^Add “Boiler service” on Thu 7 Jan at /);
  expect(line("kitchen")).toBe("Dinners are planned to Sunday and the shopping list is ready.");
  await app.press("id:trustme-agent-row-study");
  await app.waitUntil(() => line("study") === "Starting a picture");
});

test("a household chat has no tabs, pills or tool names; attach, the field and Stop are in one row", async () => {
  for (const window of [MAC, PHONE]) {
    using app = await open(ENTRY, at(chat("study"), "default", window));
    await app.waitFor("id:message-input");
    await app.waitFor("text:Let’s draw it first.");
    await app.wait(500);
    for (const id of ["trustme-chat-tabs", "combined-model-selector", "composer-mcp-pill", "composer-diff-stat-pill", "context-window-meter", "composer-work-pill", "background-work-pill", "side-panel-toggle"]) {
      expect([id, app.count("id:" + id)]).toEqual([id, 0]);
    }
    for (const text of app.texts()) expect(text).not.toMatch(/generate_image|gmail_|claude/i);
    const middle = (id: string) => app.layout(id)!.y + app.layout(id)!.height / 2;
    const stop = app.layout("id:message-input-stop-button")!;
    expect(Math.abs(middle("id:message-input") - (stop.y + stop.height / 2))).toBeLessThan(4);
    expect(app.accessibility("id:message-input-stop-button")?.label).toBe("Stop helper");
    expect(app.accessibility("id:trustme-chat-more")?.label).toContain("Chats and files");
    expect(app.accessibility("id:trustme-chat-settings")?.label).toContain("ettings");
  }
});

test("a chat with a task list has no Work column, tab or pill: the header and the chat have the whole width", async () => {
  for (const window of [{ ...MAC, width: 1600 }, PHONE]) {
    using app = await open(ENTRY, at(chat("kitchen"), "tasks", window));
    await app.waitFor("id:message-input");
    await app.wait(1000);
    for (const id of ["work-column", "work-card", "work-tasks", "composer-work-pill", "agent-task-list-header"]) expect([id, app.count("id:" + id)]).toEqual([id, 0]);
    const header = app.layout("id:session-header")!;
    // To the window's edge, past the gap Hoorse's panes keep there.
    expect(header.x + header.width).toBeGreaterThanOrEqual(window.width - 8);
  }
});
