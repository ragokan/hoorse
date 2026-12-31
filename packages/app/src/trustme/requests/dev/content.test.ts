// What a request says before anyone answers it: an email and an event in full, and everything shown when either can't be read.
import { expect, test } from "nsh/test";
import { people, parseAddress, rawText, readWish, wishLine } from "../content";
import { questionWords } from "../store";
import { stepsLabel, stepWords } from "../words";

const NOW = new Date(2027, 0, 1, 12);
const email = (input: Record<string, unknown>, resources: string[]) => readWish({ action: "gmail_send_message", resources }, input, NOW);
const event = (input: Record<string, unknown>) => readWish({ action: "calendar_create_event", resources: ["Boiler service"] }, { summary: "Boiler service", ...input }, NOW);

test("an email: everyone it goes to, the subject and the body", () => {
  const wish = email(
    { to: ["Jo Example <jo@example.test>", "priya.k@example.test"], cc: ["x91@example.test"], bcc: ["sam@example.test"], subject: "Dinner", body: "Hi both" },
    ["Jo Example <jo@example.test>", "priya.k@example.test", "x91@example.test", "sam@example.test"],
  );
  expect(wish).toEqual({
    kind: "email",
    email: {
      to: [{ name: "Jo Example", address: "jo@example.test" }, { name: "Priya K", address: "priya.k@example.test" }],
      cc: [{ address: "x91@example.test" }],
      bcc: [{ name: "Sam", address: "sam@example.test" }],
      subject: "Dinner",
      body: "Hi both",
      reply: false,
    },
  });
  expect(wishLine(wish, [])).toBe("Send “Dinner” to Jo Example, Priya K and 2 others?");
});

test("an email whose formatted version says something else shows both", () => {
  const wish = email({ to: ["jo@example.test"], subject: "Hi", body: "See you", htmlBody: '<p>Pay <a href="https://pay.example.test">here</a></p>' }, ["jo@example.test"]);
  expect(wish.kind === "email" && wish.email.formatted).toBe("Pay here (https://pay.example.test)");
  const same = email({ to: ["jo@example.test"], subject: "Hi", body: "See you", htmlBody: "<b>See</b> you" }, ["jo@example.test"]);
  expect(same.kind === "email" && same.email.formatted).toBe("The same words, with formatting.");
});

test("an email that can't be read, names someone the request doesn't, or has a field nobody knows shows all of it instead", () => {
  const broken: [Record<string, unknown>, string[]][] = [
    [{ recipient: "sam", text: "?" }, ["sam@example.test"]],
    [{ to: "jo@example.test", subject: "Hi", body: "" }, ["jo@example.test"]],
    [{ to: ["jo@example.test"], subject: "Hi", body: "" }, ["priya@example.test"]],
    [{ to: ["jo@example.test"], subject: "Hi", body: "", sendAt: "noon" }, ["jo@example.test"]],
  ];
  for (const [input, resources] of broken) {
    expect(email(input, resources)).toEqual({ kind: "other", title: "Send an email?" });
    const text = rawText({ action: "gmail_send_message", resources }, input);
    for (const part of [...Object.keys(input), ...resources]) expect(text).toContain(part);
  }
  expect(readWish({ action: "gmail_send_message", resources: [] }, "not an object", NOW).kind).toBe("other");
});

test("an event: its day, times, place, notes and guests", () => {
  const wish = event({ startTime: "2027-01-07T14:00:00", endTime: "2027-01-07T16:00:00", location: "Home", description: "Be in.", attendees: ["sam@example.test"] });
  if (wish.kind !== "event") throw new Error("not an event");
  expect(wish.event.day).toBe("Thursday 7 January");
  expect(wish.event.time).toContain(" to ");
  expect(wish.event).toMatchObject({ title: "Boiler service", place: "Home", notes: "Be in.", guests: [{ name: "Sam", address: "sam@example.test" }] });
  expect(wish.event.zone).toBeUndefined();
  expect(wishLine(wish, [])).toMatch(/^Add “Boiler service” on Thu 7 Jan at /);
});

test("an event says its year, its last day, another time zone and another calendar when they are not the usual ones", () => {
  const wish = event({ startTime: "2028-01-07T14:00:00", endTime: "2028-01-08T09:00:00", timeZone: "Pacific/Kiritimati", calendarId: "team@example.test" });
  if (wish.kind !== "event") throw new Error("not an event");
  expect(wish.event.day).toBe("Friday 7 January 2028");
  expect(wish.event.time).toContain(" on Saturday 8 January 2028");
  expect(wish.event.zone).toBe("Time in Kiritimati, not on your clock.");
  expect(wish.event.calendar).toBe("team@example.test");
  // A day that does not exist, no end, or a title the request does not name.
  for (const input of [{ startTime: "2027-02-30T14:00:00", endTime: "2027-02-30T15:00:00" }, { startTime: "2027-01-07T14:00:00" }, { summary: "Other", startTime: "2027-01-07T14:00:00", endTime: "2027-01-07T15:00:00" }]) {
    expect(event(input)).toEqual({ kind: "other", title: "Add something to the calendar?" });
  }
});

test("any other tool: a plain question, its fields, and what it is about when the fields don't say", () => {
  expect(readWish({ action: "garage_open_door", resources: ["left"] }, { door: "left", stayOpenFor: 5 }, NOW)).toEqual({
    kind: "other",
    title: "Do “garage open door”?",
    rows: [["door", "left"], ["stay open for", "5"]],
  });
  expect(readWish({ action: "external_directory", resources: ["/other/*"] }, { command: "ls" }, NOW)).toMatchObject({ rows: [["command", "ls"], ["about", "/other/*"]] });
  // A nested or long value has no row of its own: the card opens with everything.
  expect(readWish({ action: "tidy", resources: [] }, { plan: { deep: true } }, NOW)).toEqual({ kind: "other", title: "Do “tidy”?" });
});

test("people and addresses: a few by name, the rest counted", () => {
  expect(parseAddress('"Jo" <jo@example.test>')).toEqual({ name: "Jo", address: "jo@example.test" });
  expect(people(["jo", "priya", "mina"].map((name) => ({ name, address: name })))).toBe("jo, priya and mina");
  expect(people(["a", "b", "c", "d", "e"].map((address) => ({ address })))).toBe("a, b and 3 others");
});

test("steps are sentences, never a tool's name", () => {
  expect(stepWords("gmail_read_thread", "completed")).toBe("Read an email");
  expect(stepWords("gmail_send_message", "failed")).toBe("The email wasn’t sent");
  expect(stepWords("garage_open_door", "running")).toBe("Working on it");
  expect(stepWords("webfetch", "failed")).toBe("Couldn’t finish: reading a web page");
  expect(stepWords("thinking", "running")).toBeUndefined();
  const none = { agentRequestCount: 0, agentErrorCount: 0, editedFileCount: 0, readFileCount: 0, searchCount: 0, agentMessageCount: 0, commandCount: 0, otherToolCount: 0, hoorseActions: {} };
  expect(stepsLabel({ ...none, readFileCount: 2, commandCount: 1, otherToolCount: 2 } as unknown as Parameters<typeof stepsLabel>[0])).toBe("Read 2 files and took 3 more steps");
  expect(stepsLabel({ ...none, otherToolCount: 1 } as unknown as Parameters<typeof stepsLabel>[0])).toBe("Took 1 step");
});

test("a question's words are the question, wherever it was put, and the rest is kept", () => {
  const form = (title: string, description?: string) => ({ id: "f", sessionID: "s", fields: [{ key: "q", type: "string", title, description }] }) as unknown as Parameters<typeof questionWords>[0];
  expect(questionWords(form("Train", "Which train should I plan around?"))).toEqual({ words: "Which train should I plan around?" });
  expect(questionWords(form("Which cache?", "Results change often."))).toEqual({ words: "Which cache?", more: "Results change often." });
  expect(questionWords(form("Saturday", "Who drives?"))).toEqual({ words: "Who drives?", more: "Saturday" });
  expect(questionWords({ id: "f", sessionID: "s", fields: [] } as unknown as Parameters<typeof questionWords>[0])).toEqual({ words: "It has a question for you." });
});
