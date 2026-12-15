// The archive questions (archive/question.ts): an idle agent archives without asking, but a
// local-only archive (a folder that cannot be inspected) always asks its explicit warning.
//   nsh test src/features/history/logic/archive-question.test.ts
import { expect, test } from "nsh/test";
import { reviewQuestion } from "../../composer/archive";
import { buildLocalArchiveQuestion, inspectionArchiveQuestion } from "./archive-question";

const idle = { sessions: [{ session: { id: "ses_1", title: "One" }, running: false }] };

test("an idle inspection asks nothing; a local one always asks the local-only warning", () => {
  expect(inspectionArchiveQuestion(["ses_1"], idle)).toBeNull();
  const local = inspectionArchiveQuestion(["ses_1"], {
    ...idle,
    scope: "local",
    recovery: { available: false, pendingInputUnknownSessionIDs: ["ses_1"] },
  });
  expect(local).toEqual({
    title: "Archive local chats only?",
    message:
      "Only local chats will be archived. Folders will be kept. Pending input in missing folders could not be checked.",
    confirmLabel: "Archive local chats",
    cancelLabel: "Cancel",
    destructive: true,
  });
});

test("the local question names running local work", () => {
  const question = buildLocalArchiveQuestion({
    sessions: [{ session: { id: "ses_1" }, running: true }],
    recovery: { pendingInputUnknownSessionIDs: [] },
  });
  expect(question.message).toBe(
    "Only local chats will be archived. Folders will be kept. Local running work will be stopped.",
  );
});

test("the composer review asks the local question on a local inspection", () => {
  const facts = { agents: 1, name: "One", subagents: 0, running: 0 };
  expect(reviewQuestion({ check: { inspection: idle }, facts })).toBeNull();
  const local = reviewQuestion({ check: { inspection: { ...idle, scope: "local" } }, facts });
  expect(local?.title).toBe("Archive local chats only?");
});

test("the question names running work and the subagents that go with it", () => {
  expect(inspectionArchiveQuestion(["ses_1"], { sessions: [{ session: { id: "ses_1", title: "X" }, running: true }] })?.message).toBe(
    "It is still running and will be stopped.",
  );
  const tree = (title?: string, running = false) => ({
    sessions: [{ session: { id: "ses_1", title }, running }, { session: { id: "sub_1" } }, { session: { id: "sub_2" } }],
  });
  const both = inspectionArchiveQuestion(["ses_1"], tree("Audit", true));
  expect(both?.title).toBe('Archive "Audit"?');
  expect(both?.message).toBe("It also archives its 2 subagents. 1 agent is still running and will be stopped.");
  expect(inspectionArchiveQuestion(["ses_1"], tree())?.title).toBe("Archive this agent?");
});
