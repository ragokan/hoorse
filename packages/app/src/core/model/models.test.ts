import { describe, expect, test, test as it } from "nsh/test";
import { parseVcsInfo } from "./git";
import { formatTimeOfDay } from "../time";
import { poolUsageLimitMessage } from "./usage-limit";
import { resolveTimelineSyncState } from "./sync-status";
import { OWNER_PERMISSIONS } from "@hoorse/protocol/messages";
import type { ConnectedClient } from "@hoorse/protocol/connected-clients";
import { clientHint, clientTitle, describeClientDevice, describeClientRoute, groupClients, summarizePermissions } from "./connected-clients";
import type { JsonValue } from "@opencode/client";
import type { MessageInfo } from "../types";
import { scriptJob } from "./script-job";

describe("git model", () => {
  describe("responses", () => {
    test("native VCS in the daemon's { location, data } shape", () => {
      const location = { directory: "/repo" };
      expect(parseVcsInfo({ location, data: { provider: "git", branch: { current: "feat", default: "main" } } })).toEqual({
        provider: "git",
        branch: { current: "feat", default: "main" },
      });
      expect(parseVcsInfo({ location, data: { branch: {} } })).toEqual({ branch: {} });
      expect(() => parseVcsInfo({ branch: "main", root: "/repo" })).toThrow("Unexpected vcs response");
    });
  });
});

describe("usage limits", () => {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const clock = (at: number) => formatTimeOfDay(at);
  const weekdayAt = (at: number) => `${WEEKDAYS[new Date(at).getDay()]} ${clock(at)}`;
  const dateAt = (at: number) => {
    const date = new Date(at);
    return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${clock(at)}`;
  };

  describe("poolUsageLimitMessage", () => {
    const recorded = Date.parse("2026-11-11T19:00:00.000Z");

    test("within a day of the recorded failure: clock time only, no countdown, no ISO", () => {
      const message = poolUsageLimitMessage({ retryAfterMs: 3_798_000 }, recorded);
      expect(message).toBe(`Claude usage limited. Resets at ${clock(recorded + 3_798_000)}.`);
      expect(message).not.toContain("(in ");
      expect(message).not.toContain("T21:03");
    });

    test("within a week: weekday and clock time", () => {
      expect(poolUsageLimitMessage({ retryAfterMs: 2 * 86_400_000 + 3_600_000 }, recorded)).toBe(
        `Claude usage limited. Resets at ${weekdayAt(recorded + 2 * 86_400_000 + 3_600_000)}.`,
      );
    });

    test("past a week: date and clock time", () => {
      expect(poolUsageLimitMessage({ retryAfterMs: 30 * 86_400_000 + 3_600_000 }, recorded)).toBe(
        `Claude usage limited. Resets at ${dateAt(recorded + 30 * 86_400_000 + 3_600_000)}.`,
      );
    });

    test("the branch is relative to the recorded time, never Date.now()", () => {
      // Recorded in 2020; relative to the wall clock this reset is years in the past and
      // would read as a bare clock time. Relative to recordedAt it is two days out.
      const old = Date.parse("2020-01-01T19:00:00.000Z");
      expect(poolUsageLimitMessage({ retryAfterMs: 2 * 86_400_000 + 3_600_000 }, old)).toBe(
        `Claude usage limited. Resets at ${weekdayAt(old + 2 * 86_400_000 + 3_600_000)}.`,
      );
      // Deterministic: the same recorded failure reads the same whenever it is projected.
      const limit = { retryAfterMs: 3_798_000 };
      expect(poolUsageLimitMessage(limit, recorded)).toBe(poolUsageLimitMessage(limit, recorded));
    });

    test("with no recorded failure time the full date and time always print", () => {
      const resetAt = Date.parse("2026-12-06T19:00:00.000Z");
      expect(poolUsageLimitMessage({ retryAfterMs: null, resetAt })).toBe(
        `Claude usage limited. Resets at ${dateAt(resetAt)}.`,
      );
      expect(poolUsageLimitMessage({ retryAfterMs: null, resetAt }, resetAt - 3_600_000)).toBe(
        `Claude usage limited. Resets at ${clock(resetAt)}.`,
      );
    });

    test("no known reset stays plain; an unsafe recorded time yields no reset", () => {
      expect(poolUsageLimitMessage({ retryAfterMs: null })).toBe("Claude usage limited.");
      expect(poolUsageLimitMessage({ retryAfterMs: null }, 0)).toBe("Claude usage limited.");
      for (const recordedAt of [Number.NaN, Number.POSITIVE_INFINITY, -1, Number.MAX_SAFE_INTEGER])
        expect(poolUsageLimitMessage({ retryAfterMs: 3_798_000 }, recordedAt)).toBe("Claude usage limited.");
      expect(poolUsageLimitMessage({ retryAfterMs: Number.MAX_SAFE_INTEGER }, 1)).toBe("Claude usage limited.");
    });
  });
});

describe("sync status", () => {
  const ready = {
    active: true,
    archived: false,
    hasDisplayedHistory: true,
    connected: true,
    phase: "ready" as const,
    historyReady: true,
    upstreamDown: false,
    cause: "open" as const,
    created: false,
    verified: false,
  };
  it("labels unread history as loading while preserving connection and error feedback", () => {
    expect(
      resolveTimelineSyncState({
        ...ready,
        hasDisplayedHistory: false,
        phase: "syncing",
        historyReady: false,
      }),
    ).toEqual({ status: "loading" });
    expect(
      resolveTimelineSyncState({ ...ready, hasDisplayedHistory: false, connected: false }),
    ).toBeNull();
    expect(
      resolveTimelineSyncState({
        ...ready,
        hasDisplayedHistory: false,
        phase: "error",
        historyReady: false,
      }),
    ).toBeNull();
    expect(
      resolveTimelineSyncState({
        ...ready,
        hasDisplayedHistory: false,
        phase: "syncing",
        historyReady: false,
        upstreamDown: true,
      }),
    ).toBeNull();
  });
  it("shows reconnect, replay and completion in sequence", () => {
    expect(resolveTimelineSyncState({ ...ready, connected: false, phase: "disconnected" })).toEqual({
      status: "reconnecting",
    });
    expect(resolveTimelineSyncState({ ...ready, phase: "syncing", historyReady: false })).toEqual({
      status: "catching_up",
      ui: "status",
    });
    expect(resolveTimelineSyncState({ ...ready, historyReady: false })).toEqual({
      status: "catching_up",
      ui: "status",
    });
    expect(resolveTimelineSyncState(ready)).toBeNull();
  });
  // The store tags why it is synchronizing. Only opening a chat is worth a delayed toast; the rest
  // stay quiet until a longer ceiling, so a stuck sync is still visible (`TimelineSyncStatus`).
  const syncing = { ...ready, phase: "syncing" as const, historyReady: false };
  it("stays quiet for a chat this client created, a resume and a background repair", () => {
    const quiet = { status: "catching_up", ui: "status", quiet: true };
    expect(resolveTimelineSyncState({ ...syncing, created: true })).toEqual(quiet);
    expect(resolveTimelineSyncState({ ...syncing, cause: "resume" })).toEqual(quiet);
    expect(resolveTimelineSyncState({ ...syncing, cause: "repair" })).toEqual(quiet);
    expect(resolveTimelineSyncState({ ...syncing, cause: "open" })).toEqual({
      status: "catching_up",
      ui: "status",
    });
  });
  it("shows nothing for a chat the store has confirmed unchanged, whatever else is still syncing", () => {
    for (const cause of ["open", "reconnect", "resume", "repair"] as const)
      expect(resolveTimelineSyncState({ ...syncing, cause, verified: true })).toBeNull();
    expect(resolveTimelineSyncState({ ...syncing, created: true, verified: true })).toBeNull();
    // A chat that is not confirmed keeps the toast its cause calls for.
    expect(resolveTimelineSyncState({ ...syncing, verified: false })).toEqual({
      status: "catching_up",
      ui: "status",
    });
  });
  it("keeps one Reconnecting toast through the catch-up that follows a lost connection", () => {
    expect(resolveTimelineSyncState({ ...syncing, cause: "reconnect" })).toEqual({
      status: "reconnecting",
    });
    expect(resolveTimelineSyncState({ ...ready, cause: "reconnect" })).toBeNull();
  });
  it("does not announce a reconnect while a returning window reattaches on a live connection", () => {
    const detached = { ...ready, phase: "disconnected" as const };
    expect(resolveTimelineSyncState({ ...detached, cause: "resume" })).toEqual({
      status: "reconnecting",
      quiet: true,
    });
    expect(resolveTimelineSyncState({ ...detached, cause: "reconnect" })).toEqual({
      status: "reconnecting",
    });
    expect(resolveTimelineSyncState({ ...detached, cause: "resume", connected: false })).toEqual({
      status: "reconnecting",
    });
  });
  it("keeps stopped service, errors, archived and hidden sessions out of transient status", () => {
    expect(
      resolveTimelineSyncState({ ...ready, phase: "disconnected", upstreamDown: true }),
    ).toBeNull();
    expect(resolveTimelineSyncState({ ...ready, phase: "error" })).toBeNull();
    expect(resolveTimelineSyncState({ ...ready, connected: false, archived: true })).toBeNull();
    expect(resolveTimelineSyncState({ ...ready, connected: false, active: false })).toBeNull();
  });
});

describe("connected clients", () => {
  const client: ConnectedClient = {
    id: "s",
    current: false,
    name: null,
    platform: "ios",
    osVersion: "26.1",
    clientType: "mobile",
    appVersion: "0.8.16",
    route: "tailscale",
    encrypted: false,
    permissions: ["daemon.read"],
    connectedAt: 0,
    sockets: 1,
  };

  describe("connected clients", () => {
    it("summarizes permissions as full access, read only or a count", () => {
      expect(summarizePermissions(OWNER_PERMISSIONS)).toBe("Full access");
      expect(summarizePermissions(["daemon.read", "session.read", "files.read"])).toBe("Read only");
      expect(summarizePermissions(["daemon.read", "session.write"])).toBe("2 permissions");
      expect(summarizePermissions(["session.write"])).toBe("1 permission");
      expect(summarizePermissions([])).toBe("0 permissions");
    });

    it("names every client by its own label, or by its kind", () => {
      expect(clientTitle(client)).toBe("iOS");
      expect(clientTitle({ ...client, name: "iPhone" })).toBe("iPhone");
      expect(clientTitle({ ...client, name: "studio", current: true })).toBe("studio");
      expect(clientTitle({ ...client, platform: null, clientType: "cli" })).toBe("CLI");
      // A long device name must not push the route and version out of the row.
      expect(clientHint({ ...client, name: "samsung SM-S938B" })).toBe("Tailscale · v0.8.16");
      expect(clientHint({ ...client, appVersion: null })).toBe("Tailscale");
    });

    it("puts only the daemon's current connection under This device, whatever others call themselves", () => {
      const me = { ...client, id: "me", name: "studio", current: true };
      // Lookalikes of "This device": a zero-width non-joiner, a Cyrillic і and the plain words.
      const fakes: ConnectedClient[] = [
        { ...client, id: "fake-0", name: "This device\u200C" },
        { ...client, id: "fake-1", name: "Th\u0456s device" },
        { ...client, id: "fake-2", name: "This device" },
      ];
      const cli = { ...client, id: "cli", platform: null, clientType: "cli" as const };
      const mine = { ...cli, id: "my-cli", current: true };
      const groups = groupClients([me, ...fakes, cli, mine]);
      expect(groups.thisDevice.map((entry) => entry.id)).toEqual(["me", "my-cli"]);
      expect(groups.others.map((entry) => clientTitle(entry))).toEqual([
        "This device\u200C",
        "Th\u0456s device",
        "This device",
      ]);
      expect(groups.tools.map((entry) => entry.id)).toEqual(["cli"]);
    });

    it("describes the route and the device", () => {
      expect(describeClientRoute({ route: "lan", encrypted: true })).toBe("LAN, encrypted");
      expect(describeClientRoute({ route: "tunnel", encrypted: true })).toBe("Tunnel");
      expect(describeClientRoute({ route: "local", encrypted: false })).toBe("Local");
      expect(describeClientDevice(client)).toBe("iOS 26.1");
      expect(describeClientDevice({ ...client, platform: "desktop", osVersion: "macOS 26.1" })).toBe(
        "macOS 26.1",
      );
      expect(describeClientDevice({ ...client, platform: "web", osVersion: "MacIntel" })).toBe("Web");
    });
  });
});

describe("script jobs", () => {
  const JOB = "cm_job_1";
  const model = { providerID: "anthropic", id: "claude-sonnet-5-5" };

  function call(input: Record<string, JsonValue>, jobID: string | undefined, status: "completed" | "streaming" = "completed", name = "execute"): MessageInfo {
    return {
      id: "msg_call_" + String(input.code),
      type: "assistant",
      agent: "build",
      model,
      content: [
        {
          type: "tool",
          id: "prt_1",
          name,
          state:
            status === "streaming"
              ? { status: "streaming", input: JSON.stringify(input) }
              : { status, input, content: [{ type: "text", text: "Script started in the background." }], metadata: jobID ? { jobID } : {} },
          time: { created: 1 },
        },
      ],
      time: { created: 1 },
    };
  }

  function notice(jobID: string, state: string, body: string, source = "codemode"): MessageInfo {
    return {
      id: "msg_notice_" + jobID + state,
      type: "synthetic",
      text: `<background-result kind="codemode" id="${jobID}" state="${state}">\n${body}\n</background-result>`,
      description: "Script",
      metadata: { source, jobID, state },
      time: { created: 2 },
    };
  }

  test("the code is the execute call's input, found by the job id in its metadata", () => {
    const messages = [call({ code: "return 1", background: true }, JOB), call({ code: "return 2" }, "cm_other")];
    expect(scriptJob(messages, JOB)).toEqual({ code: "return 1" });
    expect(scriptJob(messages, "cm_other")).toEqual({ code: "return 2" });
    expect(scriptJob(messages, "cm_none")).toEqual({});
  });

  test("only a finished execute call with the id counts: not another tool, an unlinked call or one still streaming", () => {
    expect(scriptJob([call({ code: "x" }, JOB, "completed", "shell")], JOB)).toEqual({});
    expect(scriptJob([call({ code: "x" }, undefined)], JOB)).toEqual({});
    expect(scriptJob([call({ code: "x" }, JOB, "streaming")], JOB)).toEqual({});
    expect(scriptJob([call({ code: 7 }, JOB)], JOB)).toEqual({});
  });

  test("the result is the notice's body, without its wrapper, and how it ended", () => {
    const body = '{"done":true}\n\nLogs:\nearly line 1\nlate line gate-body';
    expect(scriptJob([notice(JOB, "completed", body)], JOB)).toEqual({ result: { output: body, end: "completed" } });
    expect(scriptJob([notice(JOB, "error", "Error: boom")], JOB).result).toEqual({ output: "Error: boom", end: "error" });
    expect(scriptJob([notice(JOB, "cancelled", "")], JOB).result?.end).toBe("cancelled");
  });

  test("a notice of another job, another source or an unknown state is not the result", () => {
    expect(scriptJob([notice("cm_other", "completed", "x")], JOB)).toEqual({});
    expect(scriptJob([notice(JOB, "completed", "x", "shell")], JOB)).toEqual({});
    expect(scriptJob([notice(JOB, "running", "x")], JOB)).toEqual({});
  });

  test("the call and the notice are found in any order, each from its own page of messages", () => {
    const messages = [notice(JOB, "completed", "out"), call({ code: "return 1" }, JOB)];
    expect(scriptJob(messages, JOB)).toEqual({ code: "return 1", result: { output: "out", end: "completed" } });
    expect(scriptJob([...messages].reverse(), JOB)).toEqual({ code: "return 1", result: { output: "out", end: "completed" } });
  });
});
