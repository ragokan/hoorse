// The Work card's Automations: which automations concern a session, the order they are listed in, and their short words.
//   nsh test src/features/work/automations.test.ts
import { expect, test } from "nsh/test";
import type { AutomationInfo } from "../../core/ext";
import { sessionAutomations, shortRunTime, shortTrigger, whenLine } from "./automations";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// A Friday, 14:30 UTC.
const NOW = Date.UTC(2026, 11, 18, 14, 30);

function automation(over: Partial<AutomationInfo> & { id: string }): AutomationInfo {
  return {
    name: over.id,
    projectID: "prj_x",
    directory: "/work/x",
    trigger: { type: "every", every: "5 minutes" },
    tz: "UTC",
    action: { type: "code", code: "1" },
    status: "active",
    runCount: 0,
    time: { created: NOW - HOUR, updated: NOW - HOUR },
    ...over,
  };
}
const prompt = (session: string): AutomationInfo["action"] => ({ type: "prompt", prompt: "wake", to: { session } });
const clock = (value: number, zone = "UTC") => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: zone }).format(value);
const ids = (rows: { automation: AutomationInfo }[]) => rows.map((row) => row.automation.id);
const noSubagents = () => new Set<string>();

test("a session's automations are the ones it created, the ones that prompt it and its subagents'", () => {
  const rows = sessionAutomations(
    [
      automation({ id: "own", sessionID: "ses_a" }),
      automation({ id: "aimed", sessionID: "ses_b", action: prompt("ses_a") }),
      automation({ id: "child", sessionID: "ses_child" }),
      automation({ id: "child-wakes", sessionID: "ses_grandchild", action: prompt("ses_a") }),
      automation({ id: "other", sessionID: "ses_b", action: prompt("ses_b") }),
      automation({ id: "unowned", action: { type: "shell", command: "true" } }),
      automation({ id: "unowned-aimed", action: prompt("ses_a") }),
    ],
    "ses_a",
    () => new Set(["ses_child", "ses_grandchild"]),
  );
  expect(rows.map((row) => [row.automation.id, row.origin, row.wakes]).toSorted()).toEqual([
    ["aimed", "elsewhere", true],
    ["child", "subagent", false],
    ["child-wakes", "subagent", true],
    ["own", "own", false],
    ["unowned-aimed", "elsewhere", true],
  ]);
});

test("a prompt that targets a new subagent wakes nobody, and one for another session is that session's", () => {
  const rows = sessionAutomations(
    [
      automation({ id: "fresh", sessionID: "ses_a", action: { type: "prompt", prompt: "go", to: { subagent: "general" } } }),
      automation({ id: "elsewhere", sessionID: "ses_a", action: prompt("ses_b") }),
    ],
    "ses_a",
    noSubagents,
  );
  expect(rows.map((row) => [row.automation.id, row.wakes])).toEqual([
    ["fresh", false],
    ["elsewhere", false],
  ]);
});

test("the subagents are listed only when some automation has another creator", () => {
  let asked = 0;
  const descendants = () => {
    asked++;
    return new Set(["ses_child"]);
  };
  sessionAutomations([automation({ id: "own", sessionID: "ses_a" }), automation({ id: "aimed", sessionID: "ses_b", action: prompt("ses_a") })], "ses_a", descendants);
  expect(asked).toBe(1);
  asked = 0;
  sessionAutomations([automation({ id: "own", sessionID: "ses_a" }), automation({ id: "unowned" })], "ses_a", descendants);
  expect(asked).toBe(0);
  asked = 0;
  sessionAutomations([automation({ id: "x", sessionID: "ses_x" }), automation({ id: "y", sessionID: "ses_y" }), automation({ id: "z", sessionID: "ses_z" })], "ses_a", descendants);
  expect(asked).toBe(1);
});

test("a finished one-off timer leaves the list; a paused one stays and so does a recurring one that ran out", () => {
  const at = (id: string, status: AutomationInfo["status"]) =>
    automation({ id, sessionID: "ses_a", status, trigger: { type: "at", at: new Date(NOW - HOUR).toISOString() }, action: prompt("ses_a") });
  const rows = sessionAutomations(
    [at("fired", "done"), at("held", "paused"), automation({ id: "expired", sessionID: "ses_a", status: "done" }), at("soon", "active")],
    "ses_a",
    noSubagents,
  );
  expect(ids(rows).toSorted()).toEqual(["expired", "held", "soon"]);
});

test("the list runs soonest first, then the active ones with no next run, the paused ones and the done ones, newest first", () => {
  const own = (id: string, over: Partial<AutomationInfo>) => automation({ id, sessionID: "ses_a", ...over });
  const rows = sessionAutomations(
    [
      own("done-old", { status: "done", time: { created: NOW - 5 * DAY, updated: NOW } }),
      own("paused", { status: "paused", nextDueAt: NOW + MIN }),
      own("later", { nextDueAt: NOW + 2 * HOUR }),
      own("event", { trigger: { type: "event", server: "git", event: "push" } }),
      own("done-new", { status: "done", time: { created: NOW - DAY, updated: NOW } }),
      own("soon", { nextDueAt: NOW + 3 * MIN }),
      own("paused-new", { status: "paused", time: { created: NOW, updated: NOW } }),
    ],
    "ses_a",
    noSubagents,
  );
  expect(ids(rows)).toEqual(["soon", "later", "event", "paused-new", "paused", "done-new", "done-old"]);
});

test("a trigger reads in a few words", () => {
  const trigger = (value: AutomationInfo["trigger"], over: Partial<AutomationInfo> = {}) => shortTrigger(automation({ id: "t", trigger: value, ...over }), NOW);
  expect(trigger({ type: "every", every: "5 minutes" })).toBe("every 5 min");
  expect(trigger({ type: "every", every: "1 minute" })).toBe("every 1 min");
  expect(trigger({ type: "every", every: "30 seconds" })).toBe("every 30 sec");
  expect(trigger({ type: "every", every: "6 hours" })).toBe("every 6 hours");
  expect(trigger({ type: "cron", cron: "0 9 * * 1-5" })).toBe("cron 0 9 * * 1-5");
  expect(trigger({ type: "event", server: "git", event: "push" })).toBe("on push");
});

test("a one-off timer says its time: the resolved instant, else the instant its text names, else the text", () => {
  const at = (value: string, over: Partial<AutomationInfo> = {}) => shortTrigger(automation({ id: "t", trigger: { type: "at", at: value }, ...over }), NOW);
  const due = NOW + 2 * HOUR;
  expect(at("in 2 hours", { nextDueAt: due })).toBe(`at ${clock(due)}`);
  expect(at(new Date(due).toISOString())).toBe(`at ${clock(due)}`);
  expect(at("2026-12-18T16:30:00")).toBe("at 2026-12-18T16:30:00");
});

test("the second line adds when an active automation runs next, and a timer's trigger already says it", () => {
  expect(whenLine(automation({ id: "a", nextDueAt: NOW + 5 * MIN }), NOW)).toBe(`every 5 min · next ${clock(NOW + 5 * MIN)}`);
  expect(whenLine(automation({ id: "p", status: "paused", nextDueAt: NOW + 5 * MIN }), NOW)).toBe("every 5 min");
  expect(whenLine(automation({ id: "d", status: "done" }), NOW)).toBe("every 5 min");
  expect(whenLine(automation({ id: "t", trigger: { type: "at", at: new Date(NOW + HOUR).toISOString() }, nextDueAt: NOW + HOUR }), NOW)).toBe(`at ${clock(NOW + HOUR)}`);
});

test("a run time is the clock today, the weekday this week and the date after", () => {
  const today = clock(NOW + 3 * HOUR);
  expect(shortRunTime(NOW + 3 * HOUR, "UTC", NOW)).toBe(today);
  const tomorrow = shortRunTime(NOW + DAY, "UTC", NOW);
  expect(tomorrow).toContain(clock(NOW + DAY));
  expect(tomorrow.length).toBeGreaterThan(clock(NOW + DAY).length);
  const later = shortRunTime(NOW + 10 * DAY, "UTC", NOW);
  expect(later).toContain(clock(NOW + 10 * DAY));
  expect(later).not.toBe(shortRunTime(NOW + 11 * DAY, "UTC", NOW));
  // The past is not "this week": it reads as a date.
  expect(shortRunTime(NOW - 2 * DAY, "UTC", NOW)).not.toBe(shortRunTime(NOW + 2 * DAY, "UTC", NOW));
});

test("a zone the app does not carry reads as the ISO instant", () => {
  expect(shortRunTime(0, "old/unsupported", 0)).toBe("1970-01-01T00:00:00.000Z");
});
