// Merged into this file: each former test file keeps its tests under its own describe.
// Run: nsh test src/features/composer/tracks/track-logic.test.ts
import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import { type HostStore, projectSessionTree, type SessionInfo, type SessionNode, withDescendants } from "../../../core";
import { createBackgroundWork, jobProgress } from "./background";
import { mcpLabel } from "./mcp";
import { createSubagentRows, subagentFacts, subagentPill } from "./subagents";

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

  /** A host over a catalog that changes; `asked` collects the sessions whose status was read. */
  function hostOf(initial: SessionInfo[]) {
    const catalog = signal(initial);
    const asked: string[] = [];
    const host = {
      id: "local",
      sessions: () => catalog(),
      session: (id: string) => catalog().find((entry) => entry.id === id),
      descendants: (roots: readonly SessionInfo[]) => withDescendants(catalog(), roots),
      connected: () => true,
      launchedSubagents: () => new Set<string>(),
      statusSources: (id: string) => {
        asked.push(id);
        // As the store's, it reads the catalog.
        return {
          status: catalog().length && id === working.id ? { type: "busy" } : undefined,
          permissions: [],
          forms: [],
          questionAudience: undefined,
          usageLimit: null,
          jobs: false,
        };
      },
    } as unknown as HostStore;
    return { host, catalog, asked };
  }

  test("a change of an unrelated session's record leaves the strip's rows as they are and reads no status but its own", () => {
    const others = Array.from({ length: 40 }, (_, index) => session(`ses_other_${index}`, index % 2 ? { parentID: "ses_other_0" } : {}));
    const { host, catalog, asked } = hostOf([parent, failed, working, quiet, ...others]);
    const rows = createSubagentRows(() => host, parent.id);
    const first = rows();
    expect(first.length).toBe(3);
    asked.length = 0;
    catalog.set(catalog().map((entry) => (entry.id === "ses_other_3" ? { ...entry, title: "Renamed", time: { created: 1, updated: 99 } } : entry)));
    expect(rows()).toBe(first);
    expect(asked.filter((id) => id.startsWith("ses_other"))).toEqual([]);
    catalog.set(catalog().map((entry) => (entry.id === quiet.id ? { ...entry, title: "Renamed child" } : entry)));
    expect(rows().find((row) => row.id === quiet.id)?.title).toBe("Renamed child");
  });

  test("the rows are the session's children in the session tree, in their order, whatever the catalog holds", () => {
    const find = (nodes: readonly SessionNode[], id: string): SessionNode | undefined => {
      for (const node of nodes) {
        const found = node.session.id === id ? node : find(node.children, id);
        if (found) return found;
      }
      return undefined;
    };
    let state = 7;
    const random = (limit: number) => (state = (state * 48271) % 2147483647) % limit;
    for (let round = 0; round < 30; round++) {
      const sessions = Array.from({ length: 24 }, (_, index) =>
        session(`ses_${index}`, {
          time: { created: random(6), updated: random(50), ...(random(9) === 0 ? { archived: 60 } : {}) },
          ...(index && random(4) ? { parentID: `ses_${random(index)}` } : {}),
        }),
      ).sort((left, right) => right.time.updated - left.time.updated);
      const { host } = hostOf(sessions);
      const tree = projectSessionTree([{ serverId: "local", catalog: sessions }], { keepSideChats: true });
      const live = new Map(sessions.map((entry) => [entry.id, entry]));
      for (const entry of sessions) {
        // Archiving a session archives its subagents with it, so a live session under an archived one is not compared.
        let above = entry.parentID ? live.get(entry.parentID) : undefined;
        while (above && !above.time.archived) above = above.parentID ? live.get(above.parentID) : undefined;
        if (above) continue;
        const want = [...(find(tree, entry.id)?.children ?? [])].sort((left, right) => left.session.time.created - right.session.time.created);
        expect(createSubagentRows(() => host, entry.id)().map((row) => row.id)).toEqual(want.map((node) => node.session.id));
      }
    }
  });

  test("a failed child is failed on the pill and its row, working beside it", () => {
    const { host } = hostOf([parent, failed, working, quiet]);
    const rows = createSubagentRows(() => host, parent.id)();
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
