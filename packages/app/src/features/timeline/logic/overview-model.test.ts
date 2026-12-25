import { describe, expect, test } from "nsh/test";
import type { ToolCallDetail } from "../../../core/index";
import type { AgentMessageEvent, StreamItem, ToolCallItem } from "./stream-types";
import { overviewSummaryLabel } from "./overview-label";
import { buildOverviewGroup, overviewWork } from "./overview-model";
import type { GroupableItem, ToolCallRun } from "./grouping";

const at = new Date(0);
let next = 0;
const call = (name: string, detail: ToolCallDetail, status: "running" | "completed" | "failed" = "completed"): ToolCallItem => ({
  kind: "tool_call",
  id: `c${next++}`,
  timestamp: at,
  payload: { source: "agent", data: { callId: `k${next}`, name, status, error: undefined, detail } },
});
const thought = (): GroupableItem => ({ kind: "thought", id: `t${next++}`, text: "hm", timestamp: at, status: "ready" });
const agent = (event: AgentMessageEvent): GroupableItem =>
  ({ kind: "user_message", id: `m${next++}`, text: "x", timestamp: at, sender: { id: "ses_child", title: "Worker" }, agentEvent: event }) as StreamItem as GroupableItem;
const run = (calls: GroupableItem[]): ToolCallRun => ({ id: calls[0]!.id, calls, latest: calls.at(-1)!, isSealed: true });
const summarize = (calls: GroupableItem[]) => buildOverviewGroup(run(calls)).summary;

describe("overview of a run", () => {
  test("counts thoughts, commands, searches and other tools; a file read twice or edited by two calls counts once per file", () => {
    const summary = summarize([
      thought(),
      call("bash", { type: "shell", command: "ls" }),
      call("read", { type: "read", filePath: "a.ts" }),
      call("read", { type: "read", filePath: "a.ts" }),
      call("edit", { type: "edit", filePath: "a.ts" }),
      call("patch", { type: "edit", filePath: "a.ts", filePaths: ["a.ts", "b.ts"] }),
      call("grep", { type: "search", query: "x", toolName: "grep" }),
      call("web_search", { type: "fetch", url: "https://example.com" } as ToolCallDetail),
      call("skill", { type: "generic" } as unknown as ToolCallDetail),
    ]);
    expect(summary).toMatchObject({ thoughtCount: 1, commandCount: 1, readFileCount: 1, editedFileCount: 2, searchCount: 2, otherToolCount: 1 });
  });

  test("a run summarized again reads only the calls that changed", () => {
    const calls = Array.from({ length: 50 }, (_, index) => call("read", { type: "read", filePath: `${index}.ts` }));
    const running = call("bash", { type: "shell", command: "ls" }, "running");
    expect(summarize([...calls, running])).toMatchObject({ readFileCount: 50, commandCount: 1 });
    const before = overviewWork.calls;
    const done = { ...running, payload: { source: "agent" as const, data: { ...running.payload.data, status: "completed" as const } } };
    expect(summarize([...calls, done])).toMatchObject({ readFileCount: 50, commandCount: 1 });
    expect(overviewWork.calls - before).toBe(1);
  });

  test("a message from an agent is counted by what it says (an error, a request, anything else), not as a tool", () => {
    const summary = summarize([
      agent("errored"),
      agent("permission-required"),
      agent("question-required"),
      agent("message"),
      agent("finished"),
      agent("canceled"),
      call("bash", { type: "shell", command: "ls" }),
    ]);
    expect(summary).toMatchObject({ agentErrorCount: 1, agentRequestCount: 2, agentMessageCount: 3, commandCount: 1, otherToolCount: 0 });
  });

  test("the label puts agents that need you or errored first, then the work, then the plain messages", () => {
    const label = (calls: GroupableItem[]) => overviewSummaryLabel(summarize(calls));
    expect(label([agent("permission-required"), agent("errored"), call("bash", { type: "shell", command: "ls" })])).toBe("1 agent needs you and 1 agent errored · Ran 1 command");
    expect(label([agent("question-required"), agent("permission-required"), agent("errored"), agent("errored")])).toBe("2 agents need you and 2 agents errored");
    expect(label([call("bash", { type: "shell", command: "a" }), call("bash", { type: "shell", command: "b" }), agent("finished")])).toBe("Ran 2 commands and got 1 agent message");
    expect(label([agent("finished"), agent("message")])).toBe("Got 2 agent messages");
  });
});
