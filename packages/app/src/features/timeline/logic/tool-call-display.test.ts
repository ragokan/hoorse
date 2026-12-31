// The name and summary every tool row shows (buildToolCallDisplayModel): what a call's detail, its tool name and its
// status make of them.
//   nsh test src/features/timeline/logic/tool-call-display.test.ts
import { describe, expect, test } from "nsh/test";
import { CODING_CHROME, householdChrome } from "../../../app/layout/household-chrome";
import type { ToolCallDetail } from "../../../core/index";
import { buildToolCallDisplayModel, type ToolCallDisplayInput } from "./tool-call-display";

const show = (name: string, detail: ToolCallDetail, extra: Partial<ToolCallDisplayInput> = {}) =>
  buildToolCallDisplayModel({ name, detail, status: "completed", error: null, ...extra });
const unknown = (input: unknown, output: unknown = null): ToolCallDetail => ({ type: "unknown", input, output });

describe("what the detail says", () => {
  test("files read, written and edited show their path inside the folder; an edit of several files counts them", () => {
    const cwd = "/work/app";
    expect(show("read", { type: "read", filePath: "/work/app/src/a.ts" }, { cwd })).toEqual({ displayName: "Read", summary: "src/a.ts" });
    expect(show("write", { type: "write", filePath: "/elsewhere/b.ts" }, { cwd })).toEqual({ displayName: "Write", summary: "/elsewhere/b.ts" });
    expect(show("edit", { type: "edit", filePath: "/work/app/c.ts" }, { cwd })).toEqual({ displayName: "Edit", summary: "c.ts" });
    expect(show("edit", { type: "edit", filePath: "/work/app/c.ts", filePaths: ["/work/app/c.ts", "/work/app/d.ts"] }, { cwd })).toEqual({ displayName: "Edit", summary: "2 files" });
  });

  test("a shell call shows its command, and says Backgrounded once it left a running shell behind", () => {
    const detail: ToolCallDetail = { type: "shell", command: "npm test" };
    expect(show("shell", detail)).toEqual({ displayName: "Shell", summary: "npm test" });
    expect(show("shell", detail, { metadata: { status: "running", shellID: "sh_1" } }).displayName).toBe("Shell · Backgrounded");
    expect(show("shell", detail, { status: "running", metadata: { status: "running", shellID: "sh_1" } }).displayName).toBe("Shell");
  });

  test("search, fetch and plain-text calls summarise their query, address or label", () => {
    expect(show("grep", { type: "search", query: "TODO" })).toEqual({ displayName: "Search", summary: "TODO" });
    expect(show("webfetch", { type: "fetch", url: "https://example.com/a" })).toEqual({ displayName: "Fetch", summary: "https://example.com/a" });
    expect(show("notify", { type: "plain_text", label: "Sent a note" })).toEqual({ displayName: "Notify", summary: "Sent a note" });
  });

  test("a subagent call is named for its type unless that is an agent profile id, and summarised by its description", () => {
    expect(show("task", { type: "sub_agent", subAgentType: "explore", description: "Find the retry code" })).toEqual({ displayName: "explore", summary: "Find the retry code" });
    expect(show("task", { type: "sub_agent", subAgentType: "agent_profile_9f", description: "Plan" }).displayName).toBe("Task");
  });

  test("generated media says what stage it reached, counts several files and reports a failure over the stage", () => {
    const media = (extra: Partial<Extract<ToolCallDetail, { type: "generated_media" }>>): ToolCallDetail => ({ type: "generated_media", media: "image", phase: "saved", paths: ["/work/app/out/a.png"], ...extra }) as ToolCallDetail;
    expect(show("generate_image", media({}), { cwd: "/work/app" })).toEqual({ displayName: "Saved image", summary: "out/a.png" });
    expect(show("generate_video", media({ media: "video", phase: "queued", paths: [], prompt: "a fox" }))).toEqual({ displayName: "Started rendering video", summary: "a fox" });
    expect(show("generate_image", media({ paths: ["/a.png", "/b.png"] }))).toEqual({ displayName: "Saved images", summary: "2 files" });
    expect(show("generate_image", media({ phase: "rendering" }), { status: "failed" }).displayName).toBe("Could not render image");
    expect(show("generate_image", media({ phase: "rendering" }), { status: "canceled" }).displayName).toBe("Canceled image");
  });
});

describe("what the tool's name says when the detail does not", () => {
  test("execute lists the tools its script reached, once each", () => {
    const calls = (...tools: string[]) => ({ toolCalls: tools.map((tool) => ({ tool })) });
    expect(show("execute", unknown({ code: "..." }), { metadata: calls("github.echo") }).summary).toBe("github.echo");
    expect(show("execute", unknown({ code: "..." }), { metadata: calls("github.echo", "github.echo", "search", "fs.read") }).summary).toBe("github.echo +2");
    expect(show("execute", unknown({ code: "..." }), { metadata: {} }).summary).toBeUndefined();
  });

  test("a finished thought is named for its opening heading, a running or headless one is Thinking", () => {
    const thought = (text: string, status: ToolCallDisplayInput["status"] = "completed") => show("thinking", unknown(text), { status }).displayName;
    expect(thought("**Checking the retry bounds**\n\nThe loop...")).toBe("Thought: Checking the retry bounds");
    expect(thought("# Plan\nstep one")).toBe("Thought: Plan");
    expect(thought("Just thinking out loud\nwith no heading")).toBe("Thinking");
    expect(thought("**Checking the retry bounds**", "running")).toBe("Thinking");
  });

  test("an unnamed tool reads as a sentence; a namespaced one keeps its name", () => {
    expect(show("web_search", unknown({})).displayName).toBe("Web search");
    expect(show("mcp__github__create_issue", unknown({})).displayName).toBe("mcp__github__create_issue");
    expect(show("github.create_issue", unknown({})).displayName).toBe("github.create_issue");
    expect(show("terminal", { type: "plain_text", label: "bash -l" })).toEqual({ displayName: "Terminal", summary: "bash -l" });
  });

  test("a Hoorse tool takes the Hoorse label", () => {
    expect(show("delegation.subagent_wait", unknown({ group: "reviewers" }))).toEqual({ displayName: "Wait for subagents", summary: "reviewers" });
  });
});

describe("a failed call's error text", () => {
  test("is the string, a content or message field, or the object as JSON; only a failed call has one", () => {
    const failed = (error: unknown) => show("shell", { type: "shell", command: "x" }, { status: "failed", error }).errorText;
    expect(failed("boom")).toBe("boom");
    expect(failed({ content: "from content", message: "ignored" })).toBe("from content");
    expect(failed({ message: "from message" })).toBe("from message");
    expect(failed({ code: 7 })).toBe(JSON.stringify({ code: 7 }, null, 2));
    expect(failed(null)).toBeUndefined();
    expect(show("shell", { type: "shell", command: "x" }, { error: "boom" }).errorText).toBeUndefined();
  });
});

// A generated picture's row (generated_media): Hoorse names the saved file; a household build (Trustme: no coding tools)
// names what was drawn and never the file, as its agents show the picture itself (show_image).
const FOLDER = "/Users/alex/agents/garden";
const saved = (prompt?: string): ToolCallDisplayInput => ({
  name: "generate_image",
  status: "completed",
  error: undefined,
  cwd: FOLDER,
  detail: { type: "generated_media", media: "image", phase: "saved", paths: [`${FOLDER}/images/daisy.png`], ...(prompt ? { prompt } : {}) },
});

describe("a generated picture's row", () => {
  test("Hoorse names the saved file", () => {
    expect(buildToolCallDisplayModel(saved("A daisy"))).toEqual({ displayName: "Saved image", summary: "images/daisy.png" });
  });

  test("a household build names what was drawn, never the file", () => {
    householdChrome.set({ codingTools: false, composerPlaceholder: () => "Message…" });
    try {
      expect(buildToolCallDisplayModel(saved("A daisy"))).toEqual({ displayName: "Saved image", summary: "A daisy" });
      // A finished background job's row has no prompt: the name alone.
      expect(buildToolCallDisplayModel(saved())).toEqual({ displayName: "Saved image" });
    } finally {
      householdChrome.set(CODING_CHROME);
    }
  });
});
