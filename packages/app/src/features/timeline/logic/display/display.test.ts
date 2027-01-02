// What a Hoorse tool call (subagent_*) reads as in the timeline: its label, the context after it and the sections of
// its expanded details.
//   nsh test src/features/timeline/logic/display/display.test.ts
import { describe, expect, test } from "nsh/test";
import type { ToolCallDetail } from "../../../../core/index";
import { getHoorseToolLeafName } from "../tool-name";
import { buildHoorseToolDetailSections, buildHoorseToolDisplay, getHoorseToolActionLabel } from "./index";
import { toSummaryText } from "./summary-text";

const unknown = (input: unknown, output: unknown = null, script?: { code: string; output?: string }): ToolCallDetail => ({ type: "unknown", input, output, ...(script ? { script } : {}) });
const display = (toolName: string, input: unknown) => buildHoorseToolDisplay({ toolName, detail: unknown(input) });

describe("which calls are Hoorse's", () => {
  test("a plugin tool and a Code Mode delegation are; other tools are not", () => {
    expect(getHoorseToolLeafName("subagent_send")).toBe("subagent_send");
    expect(getHoorseToolLeafName(" Subagent_Status ")).toBe("subagent_status");
    expect(getHoorseToolLeafName("delegation.subagent_wait")).toBe("subagent_wait");
    // Tools no longer registered read as any unknown tool: its own name and its details.
    for (const other of ["peer_send", "delegation.hosts", "mcp__hoorse__create_subagent", "hoorse.list_hosts", "shell", "mcp__github__create_issue", "web.websearch", "delegation.shell", "toString"])
      expect(getHoorseToolLeafName(other)).toBeNull();
  });
});

describe("label and context", () => {
  test("a message to a subagent shows its prompt; an answer to its question says so; neither prompt nor form falls back to the target", () => {
    expect(display("subagent_send", { sessionID: "ses_1", prompt: "  Run the\n   tests  " })).toEqual({ displayName: "Send message", summary: "Run the tests" });
    expect(display("subagent_send", { sessionID: "ses_1", formID: "frm_1", answer: "yes" })?.displayName).toBe("Answer question");
    expect(display("subagent_send", { sessionID: "ses_1" })).toEqual({ displayName: "Send message", summary: "ses_1" });
  });

  test("a long prompt is cut at 120 characters with an ellipsis, never inside a surrogate pair", () => {
    expect(display("subagent_send", { prompt: "x".repeat(300) })?.summary).toBe("x".repeat(119) + "…");
    expect(toSummaryText("x".repeat(118) + "😀 and more")).toBe("x".repeat(118) + "…");
    expect(toSummaryText("  \n\t ")).toBeUndefined();
  });

  test("archiving needs the tree revision it read; without it the call only inspects", () => {
    expect(display("subagent_archive", { sessionID: "ses_1", expectedTreeRevision: "r7" })?.displayName).toBe("Archive subagent");
    expect(display("subagent_archive", { sessionID: "ses_1" })?.displayName).toBe("Inspect archive");
    expect(getHoorseToolActionLabel("subagent_archive", unknown({ sessionID: "ses_1" }))).toBe("Inspected archive");
  });

  test("canonical details and other tools are not Hoorse's to show", () => {
    expect(buildHoorseToolDisplay({ toolName: "subagent_wait", detail: { type: "shell", command: "ls" } })).toBeNull();
    expect(display("shell", { command: "ls" })).toBeNull();
  });

  test("the action label follows the call's status", () => {
    const wait = (status?: "running" | "completed" | "failed" | "canceled") => getHoorseToolActionLabel("delegation.subagent_wait", unknown({ group: "g" }), status);
    expect(wait("running")).toBe("Wait for subagents");
    expect(wait()).toBe("Waited for subagents");
    expect(wait("failed")).toBe("Failed to wait for subagents");
    expect(wait("canceled")).toBe("Canceled: wait for subagents");
    expect(getHoorseToolActionLabel("shell")).toBeNull();
  });
});

describe("expanded details", () => {
  test("a message to a subagent splits its prompt from the fields, ordered, with the result unwrapped from the MCP envelope", () => {
    const sections = buildHoorseToolDetailSections(
      "subagent_send",
      { prompt: "Do it", delivery: "queue", sessionID: "ses_1", extraNote: { retries: 2, urgent: true }, tags: ["a", "b"] },
      { content: [{ type: "text", text: JSON.stringify({ delivered: true, queued: null }) }] },
    );
    expect(sections).toEqual([
      { kind: "prose", title: "Prompt", text: "Do it" },
      {
        kind: "fields",
        title: "Details",
        fields: [
          { label: "Session", value: "ses_1" },
          { label: "Delivery", value: "queue" },
          { label: "Extra note", value: "Retries: 2\nUrgent: Yes" },
          { label: "Tags", value: "• a\n• b" },
        ],
      },
      {
        kind: "fields",
        title: "Result",
        fields: [
          { label: "Delivered", value: "Yes" },
          { label: "Queued", value: "None" },
        ],
      },
    ]);
  });

  test("a call with nothing to show has no sections; a call that is not Hoorse's has none to build", () => {
    expect(buildHoorseToolDetailSections("subagent_list", undefined, undefined)).toEqual([]);
    expect(buildHoorseToolDetailSections("shell", { command: "ls" }, "out")).toBeNull();
  });
});
