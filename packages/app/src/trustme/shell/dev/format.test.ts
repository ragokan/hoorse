// The sidebar row's text: the age and the one line.
import { expect, test } from "nsh/test";
import type { AgentView } from "../../agents/types";
import { firstName, previewLine, relativeTime, workingLine } from "../format";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function agent(lastMessage?: AgentView["activity"]["lastMessage"]): AgentView {
  return {
    directory: "/agents/Sağlık-Sam/",
    name: "Sağlık - Sam",
    owner: "sam",
    sharedWith: [],
    activity: { ...(lastMessage ? { lastMessage } : {}), running: false, needsYou: 0, unread: 0 },
  };
}

const PEOPLE = [
  { id: "sam", name: "Sam Example" },
  { id: "alex", name: "Alex" },
];

test("relative time: now, minutes, hours, days, weeks; empty when unknown", () => {
  expect(relativeTime(NOW - 20_000, NOW)).toBe("now");
  expect(relativeTime(NOW + 5_000, NOW)).toBe("now");
  expect(relativeTime(NOW - 5 * MIN, NOW)).toBe("5 min");
  expect(relativeTime(NOW - 59 * MIN, NOW)).toBe("59 min");
  expect(relativeTime(NOW - 2 * 60 * MIN, NOW)).toBe("2 h");
  expect(relativeTime(NOW - 2 * 24 * 60 * MIN, NOW)).toBe("2 days");
  expect(relativeTime(NOW - 15 * 24 * 60 * MIN, NOW)).toBe("2 weeks");
  expect(relativeTime(undefined, NOW)).toBe("");
  expect(relativeTime(0, NOW)).toBe("");
});

test("a person's first name", () => {
  expect(firstName("  Sam Example ")).toBe("Sam");
  expect(firstName("")).toBe("");
});

test("the line: a person's first name before their message, the agent's own words alone, Say hello before any", () => {
  expect(previewLine(agent({ text: "Book the table", time: NOW, role: "user", author: "sam" }), PEOPLE)).toBe("Sam: Book the table");
  expect(previewLine(agent({ text: "Book the table", time: NOW, role: "user", author: "nobody" }), PEOPLE)).toBe("Book the table");
  expect(previewLine(agent({ text: "Booked.\n\nSee you   Friday", time: NOW, role: "assistant" }), PEOPLE)).toBe("Booked. See you Friday");
  expect(previewLine(agent(), PEOPLE)).toBe("Say hello");
  expect(previewLine(agent({ text: "  ", time: NOW, role: "assistant" }), PEOPLE)).toBe("Say hello");
});

test("a working agent's line: its step, what it last said, or whose message it works on", () => {
  const asked = (author: string) => agent({ text: "Book it", time: NOW, role: "user", author });
  expect(workingLine(asked("sam"), PEOPLE, "alex", "Reading an email")).toBe("Reading an email");
  expect(workingLine(agent({ text: "On it.", time: NOW, role: "assistant" }), PEOPLE, "alex", undefined)).toBe("On it.");
  expect(workingLine(asked("sam"), PEOPLE, "alex", undefined)).toBe("Working on what Sam asked");
  expect(workingLine(asked("alex"), PEOPLE, "alex", undefined)).toBe("Working on what you asked");
  expect(workingLine(agent(), PEOPLE, "alex", undefined)).toBe("Working");
});
