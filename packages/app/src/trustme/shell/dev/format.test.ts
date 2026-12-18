// The sidebar row's text: the relative time and the second line.
import { expect, test } from "nsh/test";
import type { AgentView } from "../../agents/types";
import { firstName, folderName, previewLine, relativeTime } from "../format";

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
  expect(relativeTime(NOW - 5 * MIN, NOW)).toBe("5m");
  expect(relativeTime(NOW - 59 * MIN, NOW)).toBe("59m");
  expect(relativeTime(NOW - 2 * 60 * MIN, NOW)).toBe("2h");
  expect(relativeTime(NOW - 2 * 24 * 60 * MIN, NOW)).toBe("2d");
  expect(relativeTime(NOW - 15 * 24 * 60 * MIN, NOW)).toBe("2w");
  expect(relativeTime(undefined, NOW)).toBe("");
  expect(relativeTime(0, NOW)).toBe("");
});

test("names: first name and folder tail", () => {
  expect(firstName("  Sam Example ")).toBe("Sam");
  expect(firstName("")).toBe("");
  expect(folderName("/agents/health-sam/")).toBe("health-sam");
});

test("second line: author first name before a person's message, the text alone for the agent, the folder without one", () => {
  expect(previewLine(agent({ text: "Book the table", time: NOW, role: "user", author: "sam" }), PEOPLE)).toBe("Sam: Book the table");
  expect(previewLine(agent({ text: "Book the table", time: NOW, role: "user", author: "nobody" }), PEOPLE)).toBe("Book the table");
  expect(previewLine(agent({ text: "Booked.\n\nSee you   Friday", time: NOW, role: "assistant" }), PEOPLE)).toBe("Booked. See you Friday");
  expect(previewLine(agent(), PEOPLE)).toBe("Sağlık-Sam");
  expect(previewLine(agent({ text: "  ", time: NOW, role: "assistant" }), PEOPLE)).toBe("Sağlık-Sam");
});
