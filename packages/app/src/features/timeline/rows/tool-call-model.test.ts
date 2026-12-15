// A tool row reads its presentation many times (label, target, icon, details, result): build it once per change.
//   nsh test src/features/timeline/rows/tool-call-model.test.ts
import { expect, test } from "nsh/test";
import { createToolCallModel, type ToolCallProps } from "./tool-call";
import type { TimelineEnvironment } from "../view-state";

test("a tool call's presentation is built once for repeated reads", () => {
  let toolNameReads = 0;
  const props: ToolCallProps = {
    itemId: "call_test",
    get toolName() {
      toolNameReads++;
      return "shell";
    },
    status: "completed",
    args: { command: "true" },
    result: "ok",
  };
  const env = { cwd: () => "/fixture", timeline: { permissions: () => [], sessionID: "ses_test" } } as unknown as TimelineEnvironment;
  const model = createToolCallModel(props, env);
  const first = model.presentation();
  const readsAfterFirst = toolNameReads;
  const second = model.presentation();
  expect(second).toBe(first);
  expect(toolNameReads).toBe(readsAfterFirst);
});
