// readDelegatedExecute: the lead call an execute card is named for.
// OpenCode 2.5.1 records a sub-call cut short by interruption as status "interrupted": the lead
// is the first failed call, else the first interrupted, else the first call.
import { describe, expect, test } from "nsh/test";
import { delegatedCallInterrupted } from "../../../../core/index";
import { readDelegatedExecute } from "./execute";

const detail = { type: "unknown", input: { code: "return await tools.delegation.subagent_list({});" }, output: "script result" } as never;
const via = (toolCalls: unknown[]) => readDelegatedExecute("execute", detail, { toolCalls } as never);

describe("delegatedCallInterrupted", () => {
  test("an interrupted-only batch is interrupted, an error batch is not only interrupted", () => {
    expect(delegatedCallInterrupted({ toolCalls: [{ tool: "delegation.subagent_cancel", status: "interrupted" }] })).toBe(true);
    expect(delegatedCallInterrupted({ toolCalls: [{ tool: "delegation.subagent_list", status: "error" }] })).toBe(false);
    expect(delegatedCallInterrupted({ toolCalls: [{ tool: "delegation.subagent_list", status: "completed" }] })).toBe(false);
    expect(delegatedCallInterrupted(undefined)).toBe(false);
  });
});

describe("readDelegatedExecute lead", () => {
  test("names an interrupted call when none failed", () => {
    const read = via([
      { tool: "delegation.subagent_list", status: "completed" },
      { tool: "delegation.subagent_cancel", status: "interrupted", input: { sessionID: "ses_gone" } },
    ]);
    expect(read?.lead.toolName).toBe("subagent_cancel");
    expect(read?.more).toBe(1);
  });

  test("a failed call wins over an earlier interrupted one", () => {
    const read = via([
      { tool: "delegation.subagent_cancel", status: "interrupted", input: { sessionID: "ses_gone" } },
      { tool: "delegation.subagent_status", status: "error", input: { sessionID: "ses_bad" } },
    ]);
    expect(read?.lead.toolName).toBe("subagent_status");
    expect(read?.more).toBe(1);
  });

  test("a script that also reached an MCP tool has no delegated lead", () => {
    expect(via([
      { tool: "delegation.subagent_cancel", status: "interrupted" },
      { tool: "github.echo", status: "completed" },
    ])).toBeUndefined();
  });
});