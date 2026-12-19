import type { FormAnswer } from "@opencode/client";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { object } from "./values.js";
import { ArkErrors } from "arktype/runtime";
import { FormAnswer as FormAnswerShape } from "#aot/src/delegation/delegation.schema.js";

export async function prepareQuestionAnswer(
  client: OwnServiceClient,
  sessionID: string,
  formID: string,
  value: unknown,
) {
  const form = await client.session.form.get({ sessionID, formID });
  if (form.metadata?.kind !== "question" || form.metadata?.humanOnly === true)
    throw new ToolError({ message: "This form is human-only" });
  if (form.state.status !== "pending")
    throw new ToolError({ message: "This form is already settled" });
  const answer: FormAnswer | ArkErrors = FormAnswerShape(object(value));
  if (answer instanceof ArkErrors)
    throw new ToolError({ message: `Invalid form answer: ${String(answer.issues[0].path[0])}` });
  return answer;
}
