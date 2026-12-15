// Merged in the 0.9.1 test shrink (app-features-a): each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/tracks/track-logic.test.ts
import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import type { HostStore, SessionInfo } from "../../../core";
import { createBackgroundWork } from "./background";
import { mcpLabel } from "./mcp";
import { subagentPill, subagentRows } from "./subagents";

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
});
