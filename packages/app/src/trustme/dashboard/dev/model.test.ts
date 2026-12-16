// The agents' state, order and preview on the Dashboard.
import { expect, test } from "nsh/test";
import type { DashboardAgent } from "../agents";
import { agentState, previewText, sortAgents } from "../model";

const agent = (name: string, activity: Partial<DashboardAgent["activity"]> = {}): DashboardAgent => ({
  directory: "/a/" + name.toLowerCase().replace(/\s+/g, "-"),
  name,
  owner: "alex",
  sharedWith: [],
  activity: { running: false, needsYou: 0, unread: 0, ...activity },
});

test("an agent's state: an open approval or question first, then a finished reply, then a running turn", () => {
  expect(agentState(agent("A", { needsYou: 1, unread: 3, running: true }))).toBe("needs_input");
  expect(agentState(agent("B", { unread: 1, running: true }))).toBe("attention");
  expect(agentState(agent("C", { running: true }))).toBe("running");
  expect(agentState(agent("D"))).toBe("idle");
});

test("the grid lists Needs you first, then Ready to review, In progress and Available, each by name", () => {
  const sorted = sortAgents([
    agent("Zeta"),
    agent("Lab", { running: true }),
    agent("Harbor", { needsYou: 1 }),
    agent("Notes", { unread: 2 }),
    agent("Alpha"),
  ]).map((entry) => entry.name);
  expect(sorted).toEqual(["Harbor", "Notes", "Lab", "Alpha", "Zeta"]);
});

test("the preview is the last message on one line", () => {
  expect(previewText(agent("A", { lastMessage: { text: "Two\n  lines   here", time: 1, role: "assistant" } }))).toBe(
    "Two lines here",
  );
  expect(previewText(agent("B"))).toBeUndefined();
});
