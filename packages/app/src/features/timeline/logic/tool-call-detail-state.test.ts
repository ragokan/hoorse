// When a tool call has something to open: its detail holds content a person can read (a row with none shows no
// chevron), and a running call with nothing yet shows its loading skeleton.
//   nsh test src/features/timeline/logic/tool-call-detail-state.test.ts
import { describe, expect, test } from "nsh/test";
import type { ToolCallDetail } from "../../../core/index";
import { hasMeaningfulToolCallDetail, isPendingToolCallDetail } from "./tool-call-detail-state";

const meaningful = (detail: ToolCallDetail | undefined) => hasMeaningfulToolCallDetail(detail);

describe("what a detail has to show", () => {
  test("a call with no detail, or with only blanks, has nothing to open", () => {
    expect(meaningful(undefined)).toBe(false);
    expect(meaningful({ type: "shell", command: "  " })).toBe(false);
    expect(meaningful({ type: "read", filePath: "" })).toBe(false);
    expect(meaningful({ type: "edit", filePath: "" })).toBe(false);
    expect(meaningful({ type: "search", query: " " })).toBe(false);
    expect(meaningful({ type: "fetch", url: "" })).toBe(false);
    expect(meaningful({ type: "plain_text" })).toBe(false);
    expect(meaningful({ type: "question", questions: [] } as unknown as ToolCallDetail)).toBe(false);
    expect(meaningful({ type: "generated_media", media: "image", phase: "queued", paths: [] })).toBe(false);
    expect(meaningful({ type: "unknown", input: { a: null, b: ["  ", undefined] }, output: "" })).toBe(false);
  });

  test("each kind opens once it carries what it is for", () => {
    expect(meaningful({ type: "shell", command: "ls" })).toBe(true);
    expect(meaningful({ type: "shell", command: "", output: "out" })).toBe(true);
    expect(meaningful({ type: "read", filePath: "/a.ts" })).toBe(true);
    expect(meaningful({ type: "write", filePath: "", content: "x" })).toBe(true);
    expect(meaningful({ type: "edit", filePath: "", unifiedDiff: "@@" })).toBe(true);
    expect(meaningful({ type: "search", query: "", content: "c" })).toBe(true);
    expect(meaningful({ type: "fetch", url: "", result: "r" })).toBe(true);
    expect(meaningful({ type: "plain_text", label: "L" })).toBe(true);
    expect(meaningful({ type: "generated_media", media: "image", phase: "queued", paths: [], prompt: "a fox" })).toBe(true);
    expect(meaningful({ type: "unknown", input: { a: [0] }, output: null })).toBe(true);
    expect(meaningful({ type: "unknown", input: null, output: false })).toBe(true);
  });

  test("a script or a file result opens a call whatever its kind, and a subagent's launch marker never does", () => {
    expect(meaningful({ type: "shell", command: "", script: { code: "x" } })).toBe(true);
    expect(meaningful({ type: "plain_text", files: [{ name: "a.png", mime: "image/png", uri: "media:1" }] } as ToolCallDetail)).toBe(true);
    expect(meaningful({ type: "sub_agent", description: "Find it", prompt: "go" })).toBe(false);
  });
});

describe("a running call with nothing yet", () => {
  const pending = (detail: ToolCallDetail | undefined, status: "running" | "completed" = "running", error: unknown = null) => isPendingToolCallDetail({ detail, status, error });

  test("shows its loading state until a detail, a failure or its end arrives", () => {
    expect(pending(undefined)).toBe(true);
    expect(pending({ type: "shell", command: "" })).toBe(true);
    expect(pending({ type: "shell", command: "ls" })).toBe(false);
    expect(pending(undefined, "completed")).toBe(false);
    expect(pending(undefined, "running", new Error("boom"))).toBe(false);
    expect(pending({ type: "sub_agent" })).toBe(false);
  });
});
