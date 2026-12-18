// Merged into this file: each former test file keeps its tests under its own describe.
// Run: nsh test src/features/composer/tracks/track-logic.test.ts
import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import type { HostStore, SessionInfo } from "../../../core";
import { createBackgroundWork, jobProgress } from "./background";
import { mcpLabel } from "./mcp";
import { subagentFacts, subagentPill, subagentRows } from "./subagents";

describe("background.test", () => {
  async function until(condition: () => boolean, what: string) {
    const start = Date.now();
    while (!condition()) {
      if (Date.now() - start > 3000) throw new Error("timed out waiting for " + what);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  test("the load failure latches through automatic retries until ready or an explicit retry", async () => {
    const phase = signal("loading");
    const jobs = [
      { id: "job1", kind: "script", title: "Task", status: "running", time: { started: 1000 } },
    ];
    const inventory = {
      state: () => ({ phase: phase(), data: jobs }),
      data: () => jobs,
      retain: () => () => {},
      refresh: async () => {},
    };
    const host = {
      backgroundJobs: () => inventory,
      session: () => undefined,
      connected: () => true,
    } as unknown as HostStore;
    const work = createBackgroundWork(() => host, "ses_x", true);
    expect(work.loadFailed()).toBe(false);
    phase.set("error");
    await until(() => work.loadFailed(), "the failure to latch");
    // The automatic retry starts (loading): Retry stays available.
    phase.set("loading");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(work.loadFailed()).toBe(true);
    // A read lands ready: the failure clears.
    phase.set("ready");
    await until(() => !work.loadFailed(), "the failure to clear on ready");
    // Failing again relatches; pressing Retry clears it for the manual read.
    phase.set("error");
    await until(() => work.loadFailed(), "the second failure to latch");
    await work.retry();
    expect(work.loadFailed()).toBe(false);
  });

  test("a running job's progress reads as OpenCode's TUI shows it, and leaves when the job ends", async () => {
    expect(jobProgress(undefined)).toBeUndefined();
    expect(jobProgress({ progress: 0.426 })).toBe("43%");
    expect(jobProgress({ progress: 3, total: 8, message: "Rendering" })).toBe("38%");
    expect(jobProgress({ progress: 1.4 })).toBe("100%");
    expect(jobProgress({ message: "Queued", phase: "queued" })).toBe("Queued");
    expect(jobProgress({ phase: "finalizing" })).toBe("finalizing");
    const jobs = signal<object[]>([
      { id: "vid1", kind: "video", sessionID: "ses_x", path: "/w/out.mp4", status: "running", time: { started: 1000 }, progress: { progress: 0.42 } },
    ]);
    const inventory = { state: () => ({ phase: "ready", data: jobs() }), data: () => jobs(), retain: () => () => {}, refresh: async () => {} };
    const host = { backgroundJobs: () => inventory, session: () => undefined, connected: () => true } as unknown as HostStore;
    const work = createBackgroundWork(() => host, "ses_x", true);
    await until(() => work.rows()[0]?.progress === "42%", "the progress to show");
    jobs.set([{ ...jobs()[0]!, status: "completed", time: { started: 1000, completed: 9000 } }]);
    await until(() => work.rows()[0]?.active === false, "the job to end");
    expect(work.rows()[0]!.progress).toBeUndefined();
  });
});

describe("mcp.test", () => {
  test("a pending or not-yet-connected read is Connecting..., not Couldn't load", () => {
    expect(mcpLabel({ phase: "loading", rows: undefined })).toEqual({ visible: "mcp · Connecting...", spoken: "MCP servers, Connecting...", pending: true });
    expect(mcpLabel({ phase: "disconnected", rows: undefined })).toEqual({ visible: "mcp · Connecting...", spoken: "MCP servers, Connecting...", pending: true });
    expect(mcpLabel({ phase: "error", rows: undefined, error: new Error("refused") })).toEqual({ visible: "mcp · Couldn't load", spoken: "MCP servers, Couldn't load", pending: false });
  });
});

describe("subagents.test", () => {
  function session(id: string, extra: Partial<SessionInfo> = {}): SessionInfo {
    return {
      id,
      projectID: "prj_test",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      agent: "build",
      time: { created: 1, updated: 1 },
      location: { directory: "/work/app" },
      ...extra,
    } as SessionInfo;
  }

  const parent = session("ses_parent", { title: "Parent" });
  const failed = session("ses_failed", { title: "Failed child", parentID: parent.id, outcome: "failed" });
  const working = session("ses_working", { title: "Working child", parentID: parent.id });
  const quiet = session("ses_quiet", { title: "Quiet child", parentID: parent.id });
  const sessions = [parent, failed, working, quiet];

  const host = {
    id: "local",
    sessions: () => sessions,
    edges: () => ({
      edges: sessions.filter((s) => s.parentID).map((s) => ({ parentSessionID: s.parentID!, sessionID: s.id })),
      currentOperationIDs: [],
    }),
    connected: () => true,
    launchedSubagents: () => new Set<string>(),
    statusSources: (id: string) => ({
      status: id === working.id ? { type: "busy" } : undefined,
      permissions: [],
      forms: [],
      questionAudience: undefined,
      usageLimit: null,
      jobs: false,
    }),
  } as unknown as HostStore;

  test("a failed child is failed on the pill and its row, working beside it", () => {
    const rows = subagentRows(host, parent.id);
    expect(rows.find((row) => row.id === failed.id)?.status).toBe("failed");
    expect(rows.find((row) => row.id === working.id)?.status).toBe("running");
    expect(rows.find((row) => row.id === quiet.id)?.status).toBe("done");
    expect(subagentPill(rows).accessibilityLabel).toBe("1 failed, 1 working");
  });

  test("facts keep the agent and provider prefix together, or fall back to the agent alone without a model", () => {
    expect(subagentFacts("general", { providerID: "opendesign", id: "deepseek-v4.1-flash-1214" })).toEqual({
      text: "general · opendesign/deepseek-v4.1-flash-1214",
      prefix: "general · opendesign/",
      modelID: "deepseek-v4.1-flash-1214",
      suffix: "",
    });
    expect(subagentFacts("general", { id: "claude-opus-5-5" })).toEqual({
      text: "general · claude-opus-5-5",
      prefix: "general\u00a0·\u00a0",
      modelID: "claude-opus-5-5",
      suffix: "",
    });
    expect(subagentFacts("explore", undefined)).toEqual({
      text: "explore",
      prefix: "explore",
      modelID: "",
      suffix: "",
    });
    expect(subagentFacts(undefined, undefined)).toBeNull();
  });
});
