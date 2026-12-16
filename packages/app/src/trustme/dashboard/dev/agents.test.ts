// The daemon's agent rows as the Dashboard reads them: the owner, the sharing list and the activity.
import { expect, test } from "nsh/test";
import { parseDashboardAgent, sameFolder } from "../agents";

const row = (extra: Record<string, unknown> = {}) => ({
  directory: "/home/alex/agents/harbor",
  name: "Harbor Assistant",
  owner: "alex",
  sharedWith: ["sam", ""],
  mainSessionId: "ses_harbor",
  activity: {
    running: false,
    needsYou: 2,
    unread: 1,
    lastMessage: { text: "Done with the list.", time: 1000, role: "assistant" },
  },
  ...extra,
});

test("a daemon row parses into the dashboard agent: owner, sharing and activity", () => {
  const agent = parseDashboardAgent(row());
  expect(agent?.owner).toBe("alex");
  expect(agent?.sharedWith).toEqual(["sam"]);
  expect(agent?.mainSessionId).toBe("ses_harbor");
  expect(agent?.activity).toEqual({
    running: false,
    needsYou: 2,
    unread: 1,
    lastMessage: { text: "Done with the list.", time: 1000, role: "assistant" },
  });
});

test("a row without activity reads as quiet, and a malformed last message is dropped", () => {
  const quiet = parseDashboardAgent(row({ activity: undefined }));
  expect(quiet?.activity).toEqual({ running: false, needsYou: 0, unread: 0 });
  const odd = parseDashboardAgent(
    row({
      activity: { needsYou: -3, unread: 1.5, running: "yes", lastMessage: { text: "x", time: 1, role: "system" } },
    }),
  );
  expect(odd?.activity).toEqual({ running: false, needsYou: 0, unread: 1 });
});

test("a row without a folder or a name is not an agent", () => {
  expect(parseDashboardAgent(row({ directory: "" }))).toBeUndefined();
  expect(parseDashboardAgent(row({ name: undefined }))).toBeUndefined();
  expect(parseDashboardAgent("harbor")).toBeUndefined();
});

test("folders compare without their trailing slashes", () => {
  expect(sameFolder("/a/harbor/", "/a/harbor")).toBe(true);
  expect(sameFolder("/a/harbor", "/a/lab")).toBe(false);
});
