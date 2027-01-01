// Headless tests of the household app (./Entry.tsx): the requests on the Dashboard and from a helper, a request that
// could not be read, and what a household chat leaves out.
//   nsh test src/trustme/requests/dev/requests.household.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { EMAIL_REQUEST, EVENT_REQUEST, INNER, SESSIONS } from "./household";
import { ENTRY, MAC, PHONE, at, chat, HOME, replies, textOf, settle, card, YES, NO } from "./requests-kit";

await warmUp(ENTRY, at(HOME));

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
