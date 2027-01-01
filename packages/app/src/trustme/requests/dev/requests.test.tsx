// Headless tests of the household app (./Entry.tsx): the requests in a chat, each answered once and by a real press
// only, and what each one shows. The Dashboard and the household chat are in requests.household.test.tsx.
//   nsh test src/trustme/requests/dev/requests.test.tsx
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";
import { EMAIL_REQUEST, EVENT_REQUEST, SESSIONS, TRAIN_FORM } from "./household";
import { ENTRY, PHONE, at, chat, HOME, replies, textOf, settle, card, YES, NO } from "./requests-kit";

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
