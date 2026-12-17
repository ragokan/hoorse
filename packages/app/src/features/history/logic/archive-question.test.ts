// The archive questions: an idle agent archives without asking, even when subagents go with it;
// running work asks, and a local-only archive (a folder that cannot be inspected) always asks its explicit warning.
//   nsh test src/features/history/logic/archive-question.test.ts
import { expect, test } from "nsh/test";
import { reviewQuestion } from "../../composer/archive";
import { buildLocalArchiveQuestion, inspectionArchiveQuestion } from "./archive-question";

const idle = { sessions: [{ session: { id: "ses_1", title: "One" }, running: false }] };

test("an idle inspection asks nothing; a local one always asks the local-only warning", () => {
  expect(inspectionArchiveQuestion(idle)).toBeNull();
  const local = inspectionArchiveQuestion({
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
  expect(reviewQuestion({ check: { inspection: idle } })).toBeNull();
  const local = reviewQuestion({ check: { inspection: { ...idle, scope: "local" } } });
  expect(local?.title).toBe("Archive local chats only?");
});

test("an inspection with no running work asks nothing, whatever subagents go with it", () => {
  expect(inspectionArchiveQuestion({ sessions: [{ session: { id: "ses_1" } }, { session: { id: "sub_1" } }, { session: { id: "sub_2" } }] })).toBeNull();
});

test("the question asks only about running work", () => {
  expect(inspectionArchiveQuestion({ sessions: [{ session: { id: "ses_1", title: "X" }, running: true }] })).toEqual({
    title: "Archive session?",
    message: "This stops the running work. Archive anyway?",
    confirmLabel: "Archive",
    cancelLabel: "Cancel",
    destructive: true,
  });
  expect(
    inspectionArchiveQuestion({
      sessions: [
        { session: { id: "ses_1", title: "Audit" }, running: true },
        { session: { id: "sub_1" } },
        { session: { id: "sub_2" }, running: true },
      ],
    }),
  ).toEqual({
    title: "Archive session?",
    message: "This stops the running work. Archive anyway?",
    confirmLabel: "Archive",
    cancelLabel: "Cancel",
    destructive: true,
  });
});
