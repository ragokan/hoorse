// The one state an agent shows, its words and its sidebar group.
import { expect, test } from "nsh/test";
import type { HostStore } from "../../../core";
import type { StatusBucket } from "../../../ui";
import type { AgentView } from "../types";
import { AGENT_GROUPS, agentGroup, agentState, agentStateLabel } from "../status";

const agent = (name: string, activity: Partial<AgentView["activity"]> = {}): AgentView => ({
  directory: "/a/" + name.toLowerCase().replace(/\s+/g, "-"),
  name,
  owner: "alex",
  sharedWith: [],
  activity: { running: false, needsYou: 0, unread: 0, ...activity },
});

/** The state of an agent on a host whose main conversation is in `live`. */
const stateOn = (live: StatusBucket, connected = true) => {
  const host = { connected: () => connected, sessionStatusModel: () => ({ bucket: live }) } as unknown as HostStore;
  return (entry: AgentView) => agentState(host, entry.mainSessionId === undefined ? { ...entry, mainSessionId: "ses" } : entry);
};
const state = stateOn("idle");

test("an agent's state: an open approval or question first, then a running turn, then a finished reply", () => {
  expect(state(agent("A", { needsYou: 1, unread: 3, running: true }))).toBe("needs_input");
  expect(state(agent("B", { unread: 1, running: true }))).toBe("running");
  expect(state(agent("C", { unread: 1 }))).toBe("attention");
  expect(state(agent("D"))).toBe("idle");
});

test("an agent's state is its conversation's when that says more: failed, waiting, done, and Unknown only while the host is away", () => {
  for (const live of ["needs_input", "failed", "usage_limited", "running", "waiting", "attention", "done"] as const) {
    expect(stateOn(live)(agent("A"))).toBe(live);
  }
  expect(stateOn("waiting")(agent("A", { running: true }))).toBe("waiting");
  expect(stateOn("unknown")(agent("A"))).toBe("idle");
  expect(stateOn("unknown", false)(agent("A"))).toBe("unknown");
});

test("the words and the groups: Needs you, Ready, Working, Resting", () => {
  expect(AGENT_GROUPS.map((group) => group.label)).toEqual(["Needs you", "Ready", "Working", "Resting"]);
  expect((["needs_input", "attention", "running", "idle"] as const).map(agentStateLabel)).toEqual(["Needs you", "Ready", "Working", "Resting"]);
  const host = { connected: () => true, sessionStatusModel: () => ({ bucket: "idle" }) } as unknown as HostStore;
  const groups = [agent("A", { needsYou: 1, running: true }), agent("B", { unread: 1 }), agent("C", { running: true, unread: 1 }), agent("D")].map((entry) => agentGroup(host, entry));
  expect(groups).toEqual(["needs", "review", "progress", "available"]);
});
