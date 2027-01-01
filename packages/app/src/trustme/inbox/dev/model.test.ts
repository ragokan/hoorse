// The Inbox's items: approvals first, then questions, then finished turns newest first. Visibility comes from the
// daemon's agent list; a session outside the visible folders never shows.
import { expect, test } from "nsh/test";
import type { FormInfo, PermissionRequest } from "../../../core";
import type { AgentView } from "../../agents/types";
import { summary } from "../../dashboard/screen";
import { inboxItems, type InboxSource } from "../model";

const agent = (
  name: string,
  extra: Partial<AgentView> = {},
  activity: Partial<AgentView["activity"]> = {},
): AgentView => ({
  directory: "/agents/" + name.toLowerCase(),
  name,
  owner: "alex",
  sharedWith: [],
  activity: { running: false, needsYou: 0, unread: 0, ...activity },
  ...extra,
});

const request = (id: string, sessionID: string): PermissionRequest => ({
  id,
  sessionID,
  action: "shell",
  resources: ["ls"],
});
const question = (id: string, sessionID: string): FormInfo => ({ id, sessionID, title: "Pick one", fields: [] });

function source(extra: Partial<InboxSource> & { folders?: Record<string, string> } = {}): InboxSource {
  const folders = extra.folders ?? {};
  return {
    agents: [],
    permissions: [],
    forms: [],
    folderOf: (sessionID: string) => folders[sessionID],
    ...extra,
  };
}

test("approvals come first, then questions, then finished turns newest first", () => {
  const harbor = agent("Harbor", {}, { unread: 1, lastMessage: { text: "Old reply", time: 100, role: "assistant" } });
  const lab = agent("Lab", {}, { unread: 2, lastMessage: { text: "New reply", time: 900, role: "assistant" } });
  const items = inboxItems(
    source({
      agents: [harbor, lab],
      permissions: [request("per_1", "ses_h"), request("per_2", "ses_l")],
      forms: [question("frm_1", "ses_l")],
      folders: { ses_h: harbor.directory, ses_l: lab.directory },
    }),
  );
  expect(items.map((item) => item.key)).toEqual([
    "approval:per_1",
    "approval:per_2",
    "question:frm_1",
    "notice:/agents/lab",
    "notice:/agents/harbor",
  ]);
  // Each agent once in each sentence, however much it waits on.
  expect(summary(items)).toBe("Harbor and Lab need an answer from you. Lab and Harbor have something to read.");
  expect(summary(items.slice(0, 1))).toBe("Harbor needs an answer from you.");
  expect(summary([])).toBe("Nobody is waiting for you.");
});

test("a session outside the visible folders is not in the Inbox", () => {
  const harbor = agent("Harbor");
  const items = inboxItems(
    source({
      agents: [harbor],
      permissions: [request("per_hidden", "ses_other")],
      forms: [question("frm_hidden", "ses_other")],
      folders: { ses_other: "/agents/secret" },
    }),
  );
  expect(items).toEqual([]);
});

test("a session with no known folder belongs to the agent whose main conversation it is", () => {
  const harbor = agent("Harbor", { mainSessionId: "ses_main" });
  const items = inboxItems(source({ agents: [harbor], permissions: [request("per_main", "ses_main")] }));
  expect(items.map((item) => item.agent.name)).toEqual(["Harbor"]);
});

test("read state: a read agent has no notice, and only an assistant reply is one", () => {
  const read = agent("Read", {}, { unread: 0, lastMessage: { text: "Seen", time: 5, role: "assistant" } });
  const userLast = agent("Typed", {}, { unread: 1, lastMessage: { text: "Hi", time: 6, role: "user" } });
  expect(inboxItems(source({ agents: [read, userLast] }))).toEqual([]);
});

test("a folder's questions and approvals name their agent", () => {
  const harbor = agent("Harbor");
  const [item] = inboxItems(
    source({ agents: [harbor], forms: [question("frm_1", "ses_h")], folders: { ses_h: harbor.directory } }),
  );
  expect(item?.kind).toBe("question");
  expect(item?.agent.name).toBe("Harbor");
});
