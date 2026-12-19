import type { FormMetadata } from "@opencode/client";
import { makeClient } from "../../runtime/own-service";
import { parseApply } from "../../annotations/register";
import { prepareQuestionAnswer } from "../../delegation/forms";
import { parseHidden } from "../../projects/register";
import { mutations, roots, values } from "cc-proxy/testing/golden";
import type { Probe } from "../probe";

const request = {
  sessionID: "ses_1",
  expectedRev: 2,
  ops: [
    { op: "side-chat.open", sessionID: "ses_2" },
    { op: "side-chat.close", sessionID: "ses_3" },
    { op: "unread.set", unread: true },
  ],
};
const answer = { choice: "a", many: ["x", "y"], yes: true, count: 3 };
function form(status: "pending" | "answered", metadata: FormMetadata) {
  const client = makeClient({ url: "http://fixture.invalid" });
  client.session.form.get = async ({ sessionID, formID }) => ({
    id: formID,
    sessionID,
    title: "Pick",
    fields: [{ type: "string", key: "choice" }],
    metadata,
    state: status === "pending" ? { status } : { status, answer },
  });
  return client;
}
/** The form the answer is for: its status and what the Session recorded about it. */
interface Target {
  value: unknown;
  status?: "pending" | "answered";
  metadata?: FormMetadata;
}

export const handlerProbes: Record<string, Probe> = {
  "annotations.apply": {
    cases: () => [
      ...mutations("request", request, 4, "none"),
      ...roots,
      ...values("request", request, ["ops", 2, "op"], ["side-chat.open", "other"]),
    ],
    run: (input) => parseApply(input),
  },
  "projects.hidden": {
    cases: () => [
      ...mutations("hidden", { rev: 3, projectIDs: ["prj_b", "prj_a"] }, 4, (path) =>
        path === "rev" ? "types" : "none",
      ),
      ...roots,
      ...values("hidden", { projectIDs: [] }, ["rev"], [0, 2.5, -1, 2 ** 53]),
    ],
    run: (value) => parseHidden(value),
  },
  "forms.answer": {
    cases: () => [
      ...[...mutations("answer", answer), ...roots].map(([label, value]): [string, unknown] => [
        label,
        { value },
      ]),
      ["settled", { value: answer, status: "answered" }],
      ["permission", { value: answer, metadata: { kind: "permission" } }],
      ["human only", { value: answer, metadata: { kind: "question", humanOnly: true } }],
      ["settled, bad answer", { value: {}, status: "answered" }],
      ["permission, bad answer", { value: {}, metadata: { kind: "permission" } }],
      ["human only, bad answer", { value: {}, metadata: { kind: "question", humanOnly: true } }],
    ],
    run: ({ value, status = "pending", metadata = { kind: "question" } }: Target) => {
      return prepareQuestionAnswer(form(status, metadata), "ses_1", "frm_1", value).catch(
        (error: Error) => `throws ${error.message}`,
      );
    },
  },
};
