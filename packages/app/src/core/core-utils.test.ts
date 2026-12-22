import { describe, expect, test } from "nsh/test";
import { createClientId, createMessageID } from "./ids";
import { compareText } from "./collate";
import { FallbackSegmenter, installIntlFallbacks } from "./intl";
import { MAX_OPENCODE_RESPONSE_BYTES } from "@hoorse/protocol/opencode/tool-attachment";
import { OpenCodeApi, errorMessage, type KeptAnswer } from "./api";
import { FakeTransport, buildFixture, createFixtureCore, fixtureIds, fixtureTransport } from "./fixtures";
import { loadStoredOriginal } from "./media";
import { formatTimeOfDay, formatUpdatedAt } from "./time";
import { BETA_DATA_DIR_NAME, channelOfDataDir } from "./native/app-channel";
import { readyFixtureCore, until } from "./fixtures/test-helpers";
import { buildSessionNotification, buildSessionPushNotification, readSessionAttention, sessionAssistantPreview } from "./notifications";
import { DEMAND_LIMITS, EventHub, REMOVED_SESSIONS_KEPT } from "./events";
import type { EventDemand, EventFrame, EventsTunnelState, HostTransport, OpenCodeCallResult } from "./transport";

describe("createMessageID and client ids", () => {
  describe("createMessageID", () => {
    test("has OpenCode's ascending format", () => {
      expect(createMessageID()).toMatch(/^msg_[a-f0-9]{12}[0-9A-Za-z]{14}$/);
    });

    test("orders after an earlier server message and within one millisecond", () => {
      const serverTime = 1_765_000_000_000;
      // A server id made at `serverTime` with a high counter still sorts before ours a ms later.
      const server = createMessageID(serverTime);
      const first = createMessageID(serverTime + 1);
      const second = createMessageID(serverTime + 1);
      const third = createMessageID(serverTime + 1);
      expect(first > server).toBe(true);
      expect(second > first).toBe(true);
      expect(third > second).toBe(true);
    });

    test("encodes the time in its hex prefix", () => {
      const at = 1_765_432_101_234;
      const id = createMessageID(at);
      const value = BigInt(`0x${id.slice(4, 16)}`);
      // 12 hex digits keep the low 48 bits of time*4096+counter.
      expect(value >> 12n).toBe(BigInt(at) & ((1n << 36n) - 1n));
    });
  });

  describe("createClientId", () => {
    test("is cid_ and a dashless uuid", () => {
      expect(createClientId()).toMatch(/^cid_[0-9a-f]{32}$/);
      expect(createClientId()).not.toBe(createClientId());
    });
  });
});

describe("compareText", () => {
  describe("compareText", () => {
    test("ignores case and accents at base sensitivity", () => {
      expect(compareText("alpha", "ALPHA", { sensitivity: "base" })).toBe(0);
      expect(compareText("é", "e", { sensitivity: "base" })).toBe(0);
      expect(compareText("a", "B", { sensitivity: "base" })).toBe(-1);
    });

    test("orders numbers numerically with numeric", () => {
      expect(compareText("alpha 2", "Alpha 10", { numeric: true, sensitivity: "base" })).toBe(-1);
      expect(compareText("project 10", "Project 2", { numeric: true, sensitivity: "base" })).toBe(1);
      expect(compareText("v2", "v10")).toBe(1);
    });

    test("puts lowercase before uppercase on a case-only tie, and accents after plain", () => {
      expect(compareText("a", "A")).toBe(-1);
      expect(compareText("A", "a")).toBe(1);
      expect(compareText("e", "é")).toBe(-1);
    });

    test("orders whitespace, punctuation and symbols by character code, then digits, then letters", () => {
      const list = ["b", "_", "1", " ", "+", "a", "-", "$", "~", "."];
      expect([...list].sort((x, y) => compareText(x, y))).toEqual([" ", "$", "+", "-", ".", "_", "~", "1", "a", "b"]);
    });

    test("files ø ß æ đ ł ð þ with their base letter, not after z", () => {
      const sorted = (list: string[]) => [...list].sort((x, y) => compareText(x, y));
      expect(sorted(["z", "ø", "o", "p"])).toEqual(["o", "ø", "p", "z"]);
      expect(sorted(["t", "ß", "s"])).toEqual(["s", "ß", "t"]);
      expect(sorted(["b", "æ", "a"])).toEqual(["a", "æ", "b"]);
      expect(sorted(["e", "đ", "d"])).toEqual(["d", "đ", "e"]);
      expect(sorted(["m", "ł", "l"])).toEqual(["l", "ł", "m"]);
      expect(sorted(["u", "þ", "t"])).toEqual(["t", "þ", "u"]);
    });

    test("sorts mixed-case ids as ICU does, not by code unit", () => {
      expect(compareText("ses_abc", "ses_ABD")).toBe(-1);
      expect(compareText("ses_Zed", "ses_apple")).toBe(1);
    });
  });
});

describe("the Intl.Segmenter fallback", () => {
  const segments = (text: string, granularity: "grapheme" | "word" | "sentence" = "grapheme") =>
    [...new FallbackSegmenter(undefined, { granularity }).segment(text)].map((entry) => entry.segment);

  describe("FallbackSegmenter", () => {
    test("is installed on Intl when the engine has none", () => {
      installIntlFallbacks();
      const Segmenter = (Intl as unknown as { Segmenter?: unknown }).Segmenter;
      expect(typeof Segmenter).toBe("function");
    });

    test("keeps combining marks, emoji sequences and flags whole", () => {
      expect(segments("éa")).toEqual(["é", "a"]);
      expect(segments("👍🏽!")).toEqual(["👍🏽", "!"]);
      expect(segments("👩‍👩‍👧 ok")).toEqual(["👩‍👩‍👧", " ", "o", "k"]);
      expect(segments("🇹🇷🇺🇸")).toEqual(["🇹🇷", "🇺🇸"]);
      expect(segments("🏴󠁧󠁢󠁳󠁣󠁴󠁿x")).toEqual(["🏴󠁧󠁢󠁳󠁣󠁴󠁿", "x"]);
      expect(segments("❤️a")).toEqual(["❤️", "a"]);
      expect(segments("a\r\nb")).toEqual(["a", "\r\n", "b"]);
      expect(segments("각!")).toEqual(["각", "!"]);
      expect(segments("\ń")).toEqual(["\n", "́"]);
    });

    test("reports indexes, words and sentences", () => {
      const parts = [...new FallbackSegmenter("en", { granularity: "word" }).segment("Don't stop, 42!")];
      expect(parts.map((part) => [part.segment, part.isWordLike])).toEqual([
        ["Don't", true],
        [" ", false],
        ["stop", true],
        [",", false],
        [" ", false],
        ["42", true],
        ["!", false],
      ]);
      expect(parts[2]!.index).toBe(6);
      expect(segments("One. Two? Three", "sentence")).toEqual(["One. ", "Two? ", "Three"]);
      const segmented = new FallbackSegmenter().segment("a👍🏽b");
      expect(segmented.containing(2)?.segment).toBe("👍🏽");
      expect(segmented.containing(9)).toBe(undefined);
      expect(() => new FallbackSegmenter(undefined, { granularity: "line" })).toThrow("out of range");
    });
  });
});

describe("revalidated reads", () => {
  test("a kept answer's tag goes with the read and a 304 answers from it; reads outside the list and an older daemon's untagged answers are as before", async () => {
    const sent: { path: string; headers?: Record<string, string> }[] = [];
    let reply: OpenCodeCallResult = { status: 200, headers: { etag: '"t1"' }, body: { encoding: "json", data: { output: [{ id: "p1" }] } } };
    const transport = {
      call: async (input: { path: string; headers?: Record<string, string> }) => {
        sent.push({ path: input.path, ...(input.headers ? { headers: input.headers } : {}) });
        return reply;
      },
    } as unknown as HostTransport;
    const kept = new Map<string, KeptAnswer>();
    const api = new OpenCodeApi(transport);
    api.keepAnswers({ load: async (name) => kept.get(name) ?? null, save: (name, answer) => void kept.set(name, answer) });

    // Nothing kept yet: the read asks to be tagged, and the tagged answer is kept.
    expect(await api.rpc("projects.list", null)).toEqual([{ id: "p1" }]);
    expect(sent.at(-1)).toEqual({ path: "/api/rpc/opencode-improved/projects.list", headers: { "if-none-match": '""' } });
    expect([...kept.values()]).toEqual([{ etag: '"t1"', data: { output: [{ id: "p1" }] } }]);

    // Unchanged: a 304 without a body, answered from what was kept.
    reply = { status: 304, headers: { etag: '"t1"' }, body: { encoding: "empty" } };
    expect(await api.rpc("projects.list", null)).toEqual([{ id: "p1" }]);
    expect(sent.at(-1)?.headers).toEqual({ "if-none-match": '"t1"' });

    // A read outside the list asks as before.
    reply = { status: 200, headers: {}, body: { encoding: "json", data: { output: { live: true } } } };
    expect(await api.rpc("work.state", { sessionID: "ses_1" })).toEqual({ live: true });
    expect(sent.at(-1)?.headers).toBeUndefined();

    // An older daemon answers in full and untagged: the answer is used and nothing more is kept.
    kept.clear();
    reply = { status: 200, headers: {}, body: { encoding: "json", data: { output: { me: "alex", people: [] } } } };
    expect(await api.rpc("trustme.people.list", {})).toEqual({ me: "alex", people: [] });
    expect(kept.size).toBe(0);
  });
});
describe("stored originals", () => {
  test("loadStoredOriginal: a data URI, too large (413, tunnel, over the limit), or failed", async () => {
    const fake = new FakeTransport(buildFixture(Date.now()));
    const api = new OpenCodeApi(fake);
    fake.media.set("hash_png", { mime: "image/png", data: "c3RvcmVk" });
    expect(await loadStoredOriginal(api, "media:hash_png", "image/png")).toEqual({ type: "uri", uri: "data:image/png;base64,c3RvcmVk" });
    expect(fake.calls.at(-1)?.path).toBe("/api/experimental/media/hash_png");
    expect(await loadStoredOriginal(api, "media:nope", "image/png")).toEqual({ type: "failed" });
    fake.media.set("hash_big", { mime: "image/png", data: "A".repeat(Math.ceil((MAX_OPENCODE_RESPONSE_BYTES + 3) / 3) * 4) });
    expect(await loadStoredOriginal(api, "media:hash_big", "image/png")).toEqual({ type: "too-large" });
    fake.tooLargeMedia.add("hash_413");
    expect(await loadStoredOriginal(api, "media:hash_413", "image/png")).toEqual({ type: "too-large" });
    fake.failures.set("GET /api/experimental/media/hash_tunnel", Object.assign(new Error("The reply is too large."), { code: "too_large" }));
    expect(await loadStoredOriginal(api, "media:hash_tunnel", "image/png")).toEqual({ type: "too-large" });
  });

  test("a stored original is read once and kept in memory, the least recently used dropped past 24 MB; a failed read is not kept", async () => {
    const fake = new FakeTransport(buildFixture(Date.now()));
    const api = new OpenCodeApi(fake);
    const reads = () => fake.calls.filter((call) => call.path.startsWith("/api/experimental/media/")).length;
    const put = (name: string, data: string) => fake.media.set(name, { mime: "image/png", data });
    const load = (name: string) => loadStoredOriginal(api, `media:${name}`, "image/png");
    // Four of 7 MB don't fit in 24.
    const seven = "A".repeat(7 * 1024 * 1024);
    for (const name of ["kept_1", "kept_2", "kept_3"]) {
      put(name, seven);
      await load(name);
    }
    expect((await load("kept_1")).type).toBe("uri");
    expect(reads()).toBe(3);
    put("kept_4", seven);
    await load("kept_4");
    // kept_1 was used after kept_2, so kept_2 went.
    await load("kept_1");
    await load("kept_3");
    expect(reads()).toBe(4);
    await load("kept_2");
    expect(reads()).toBe(5);
    // Asked twice at once: one read.
    put("kept_both", "c3RvcmVk");
    await Promise.all([load("kept_both"), load("kept_both")]);
    expect(reads()).toBe(6);
    expect(await load("kept_later")).toEqual({ type: "failed" });
    put("kept_later", "c3RvcmVk");
    expect((await load("kept_later")).type).toBe("uri");
  });
});

describe("error formatting", () => {
  test("errorMessage prefers the error's userMessage over its suffixed message", () => {
    const error = Object.assign(new Error("OpenCode is unavailable requestType=session.list.request code=opencode_unavailable"), {
      userMessage: "OpenCode is unavailable",
    });
    expect(errorMessage(error)).toBe("OpenCode is unavailable");
    expect(errorMessage(new Error("plain"))).toBe("plain");
    expect(errorMessage("string failure")).toBe("string failure");
    expect(errorMessage({ message: "object failure" })).toBe("object failure");
    expect(errorMessage(null)).toBe("Something went wrong.");
  });
});

describe("app channel", () => {
  describe("channelOfDataDir", () => {
    test("the beta's data folder is the beta, Hoorse's is stable", () => {
      expect(channelOfDataDir("/Users/me/Library/Application Support/Hoorse Beta")).toBe("beta");
      expect(channelOfDataDir("/Users/me/Library/Application Support/Hoorse Beta/")).toBe("beta");
      expect(channelOfDataDir("/Users/me/Library/Application Support/Hoorse")).toBe("stable");
      expect(channelOfDataDir(`/x/${BETA_DATA_DIR_NAME}`)).toBe("beta");
    });

    test("no folder, another folder, or a folder only named like the beta's is stable", () => {
      expect(channelOfDataDir(null)).toBe("stable");
      expect(channelOfDataDir(undefined)).toBe("stable");
      expect(channelOfDataDir("")).toBe("stable");
      expect(channelOfDataDir("/data/user/0/com.ragokan.hoorse/files/nsh/com.ragokan.hoorse")).toBe("stable");
      expect(channelOfDataDir("/Users/me/Hoorse Beta/inner")).toBe("stable");
      expect(channelOfDataDir("/Users/me/Library/Application Support/Hoorse Beta 2")).toBe("stable");
    });
  });
});

describe("notifications", () => {
  describe("the guarded session-notification module", () => {
    test("confirmed Claude pool refusal sends a safe usage warning without changing the native failure", () => {
      const event = {
        id: "evt_pool",
        type: "session.execution.failed",
        data: {
          sessionID: "ses_pool",
          error: {
            type: "provider.unknown",
            message:
              "Claude Code process exited with code 75. stderr: All accounts are spent; retry in 3798 seconds\ncat: write error: Broken pipe\n",
          },
        },
      };
      const original = JSON.stringify(event);
      const attention = readSessionAttention(event as never);
      if (!attention) throw new Error("Missing failure attention");
      const notification = buildSessionPushNotification({ serverId: "srv_pool", session: { title: "Pool task" }, attention });
      expect(notification).toEqual({
        title: "Usage limited: Pool task",
        body: "Usage limit reached. Try again after capacity resets.",
        data: { serverId: "srv_pool", sessionID: "ses_pool" },
      });
      expect(attention.usageLimited).toBe(true);
      expect(attention.detail).toBe(undefined);
      expect(JSON.stringify(event)).toBe(original);
    });

    test("ordinary failures keep their generic error notification", () => {
      const attention = readSessionAttention({
        type: "session.execution.failed",
        data: { sessionID: "ses_failure", error: { type: "provider.quota", message: "Quota exceeded PRIVATE_ERROR", status: 429 } },
      } as never);
      if (!attention) throw new Error("Missing failure attention");
      expect(buildSessionNotification({ serverId: "srv_pool", session: { title: "Ordinary task" }, attention })).toEqual({
        title: "Session failed: Ordinary task",
        body: "Encountered an error.",
        data: { serverId: "srv_pool", sessionID: "ses_failure" },
      });
    });

    test("a long reply is cut at 240 user-perceived characters (the Segmenter fallback)", () => {
      const reply = `${"👍🏽".repeat(239)}ab and more text`;
      const notification = buildSessionNotification({
        serverId: "srv",
        session: { location: { directory: "/Users/demo/code/harbor-api/" } },
        attention: { type: "session.execution.succeeded", sessionID: "ses_long" },
        assistantText: reply,
      })!;
      expect(notification.title).toBe("Session completed: harbor-api");
      expect(notification.body.endsWith("…")).toBe(true);
      // Whole emoji only: the cut never splits a modifier from its base.
      expect(notification.body.replace("…", "").replace(/👍🏽/gu, "").replace(/[ab]/g, "")).toBe("");
    });

    test("the preview reads only this execution's reply", () => {
      const page = {
        data: [
          { id: "msg_new", type: "user", content: [{ type: "text", text: "next question" }] },
          { id: "msg_turn1", type: "idle" },
          { id: "msg_a2", type: "assistant", content: [{ type: "reasoning", text: "x" }, { type: "text", text: "final answer" }] },
          { id: "msg_a1", type: "assistant", content: [{ type: "text", text: "earlier step" }] },
          { id: "msg_u", type: "user", content: [{ type: "text", text: "question" }] },
        ],
      };
      expect(sessionAssistantPreview(page, "evt_turn1")).toBe("final answer");
      expect(sessionAssistantPreview(page, "evt_other")).toBe(undefined);
      expect(sessionAssistantPreview(page)).toBe(undefined);
    });
  });

  describe("HostStore.completionPreview / sessionNotification", () => {
    test("a finished turn's reply becomes the completion body; permissions show their action", async () => {
      const { core, host } = await readyFixtureCore({ streamDelayMs: 1, offlineHost: false });
      const fake = fixtureTransport(core);
      await fake.streamTurn(fixtureIds.idle, { text: "Done: jitter is capped at 30 s.\n\n```ts\nconst cap = 30_000;\n```\nAll tests pass." });
      const event = fake.emitted.findLast((entry) => entry.type === "session.execution.succeeded" && entry.data.sessionID === fixtureIds.idle)!;
      expect(event.id?.startsWith("evt_")).toBe(true);
      const preview = await host.completionPreview(fixtureIds.idle, event.id);
      expect(preview).toContain("Done: jitter is capped at 30 s.");
      expect(await host.completionPreview(fixtureIds.idle)).toBe(undefined);
      expect(await host.completionPreview(fixtureIds.idle, "evt_unknown")).toBe(undefined);
      const read = fake.calls.findLast((call) => call.path === `/api/session/${fixtureIds.idle}/message`)!;
      expect(read.query).toMatchObject({ order: "desc", limit: "10" });

      const notification = await host.sessionNotification(readSessionAttention(event as never)!);
      expect(notification).toEqual({
        title: `Session completed: ${host.session(fixtureIds.idle)!.title}`,
        body: "Done: jitter is capped at 30 s. All tests pass.",
        data: { serverId: fake.serverId, sessionID: fixtureIds.idle },
      });
      const permission = await host.sessionNotification(
        readSessionAttention({ type: "permission.asked", data: { sessionID: fixtureIds.idle, action: "shell" } } as never)!,
      );
      expect(permission?.title.startsWith("Permission requested: ")).toBe(true);
      expect(permission?.body).toBe("shell");
      expect(await host.sessionNotification({ type: "session.execution.succeeded", sessionID: "ses_nope" })).toBe(null);
      core.dispose();
    });
  });
});

describe("demand leases", () => {
  function stubTransport() {
    const sent: EventDemand[] = [];
    let listener: ((frame: EventFrame) => void) | null = null;
    let state: EventsTunnelState = { events: { status: "live" }, versionMismatch: null };
    const stateListeners = new Set<(state: EventsTunnelState | null) => void>();
    const transport = {
      events(demand: EventDemand, next: (frame: EventFrame) => void) {
        sent.push(demand);
        listener = next;
        return { update: (demand: EventDemand) => void sent.push(demand), release() {} };
      },
      eventsState: () => state,
      onEventsState(next: (state: EventsTunnelState | null) => void) {
        stateListeners.add(next);
        next(state);
        return () => stateListeners.delete(next);
      },
    } as unknown as HostTransport;
    return {
      transport,
      sent,
      last: () => sent[sent.length - 1]!,
      frame: (frame: EventFrame) => listener?.(frame),
      setState(events: EventsTunnelState["events"]) {
        state = { events, versionMismatch: null };
        for (const next of [...stateListeners]) next(state);
      },
    };
  }

  function hub() {
    const stub = stubTransport();
    const events = new EventHub(() => stub.transport);
    events.start();
    return { ...stub, events };
  }

  test("a lease adds its folders and sessions until released", () => {
    const { events, last } = hub();
    const lease = events.lease({ folders: ["/w/app/"], sessions: ["ses_1"] });
    expect(lease.state()).toEqual({ phase: "active" });
    expect(last()).toEqual({ discovery: true, folders: ["/w/app"], sessions: ["ses_1"] });
    lease.update({ sessions: ["ses_2"] });
    expect(last()).toEqual({ discovery: true, folders: [], sessions: ["ses_2"] });
    lease();
    expect(lease.state()).toEqual({ phase: "released" });
    expect(last()).toEqual({ discovery: true, folders: [], sessions: [] });
  });

  test("an invalid demand is refused and sends nothing; a failed update keeps the last selection", () => {
    const { events, sent, last } = hub();
    const bad = events.lease({ folders: ["w/relative"] });
    const state = bad.state();
    expect(state.phase).toBe("error");
    if (state.phase === "error") expect(state.error.message).toBe("Select an absolute, normalized folder path");
    expect(events.lease({ sessions: ["global"] }).state().phase).toBe("error");
    expect(sent.length).toBe(1);
    const lease = events.lease({ sessions: ["ses_1"] });
    lease.update({ folders: ["/a/../b"] });
    expect(lease.state().phase).toBe("error");
    expect(last().sessions).toEqual(["ses_1"]);
  });

  test("over the daemon's limits a lease waits in error and is admitted once another releases", () => {
    const { events, last } = hub();
    const leases = Array.from({ length: DEMAND_LIMITS.folders }, (_, at) => events.lease({ folders: [`/w/p${at}`] }));
    const extra = events.lease({ folders: ["/w/extra"] });
    const state = extra.state();
    expect(state.phase).toBe("error");
    if (state.phase === "error") expect(state.error.message).toBe("Select at most 8 folders and 32 sessions per host");
    expect(last().folders).not.toContain("/w/extra");
    leases[0]!();
    expect(extra.state()).toEqual({ phase: "active" });
    expect(last().folders).toContain("/w/extra");
  });

  test("a deleted session leaves the union", () => {
    const { events, last, frame } = hub();
    events.lease({ sessions: ["ses_1", "ses_2"] });
    frame({ type: "event", event: { type: "session.deleted", data: { sessionID: "ses_1" } } });
    expect(events.isSessionRemoved("ses_1")).toBe(true);
    expect(last().sessions).toEqual(["ses_2"]);
  });

  test("the hub remembers at most REMOVED_SESSIONS_KEPT deleted sessions, oldest first out", () => {
    const { events, frame } = hub();
    for (let index = 0; index <= REMOVED_SESSIONS_KEPT; index++)
      frame({ type: "event", event: { type: "session.deleted", data: { sessionID: `ses_${index}` } } });
    expect(events.isSessionRemoved("ses_0")).toBe(false);
    expect(events.isSessionRemoved("ses_1")).toBe(true);
    expect(events.isSessionRemoved(`ses_${REMOVED_SESSIONS_KEPT}`)).toBe(true);
  });

  test("the daemon's refusal rolls back the newest folder not yet accepted", () => {
    const { events, last, frame, setState } = hub();
    const accepted = events.lease({ folders: ["/w/app"] });
    frame({ type: "reset", reason: "reconnect" }); // live: the daemon took /w/app
    const missing = events.lease({ folders: ["/w/gone"], sessions: ["ses_9"] });
    expect(last().folders).toEqual(["/w/app", "/w/gone"]);
    setState({ status: "failed", error: { code: "bad_request", message: "Folder not found: /w/gone" } });
    const state = missing.state();
    expect(state.phase).toBe("error");
    if (state.phase === "error") expect(state.error.message).toBe("Folder not found: /w/gone");
    expect(accepted.state()).toEqual({ phase: "active" });
    expect(last()).toEqual({ discovery: true, folders: ["/w/app"], sessions: [] });
    // The rolled-back union goes out and is taken.
    setState({ status: "live" });
    frame({ type: "reset", reason: "reconnect" });
    expect(accepted.state()).toEqual({ phase: "active" });
    // Other codes roll nothing back.
    const other = events.lease({ folders: ["/w/other"] });
    setState({ status: "failed", error: { code: "version_mismatch", message: "OpenCode is too old" } });
    expect(other.state()).toEqual({ phase: "active" });
  });

  test("the old per-key leases still trim instead of refusing; HostStore.lease reaches the host's hub", async () => {
    const { events, last } = hub();
    for (let at = 0; at <= DEMAND_LIMITS.folders; at++) events.leaseFolder(`/w/f${at}`);
    expect(last().folders.length).toBe(DEMAND_LIMITS.folders);
    expect(last().folders).not.toContain("/w/f0");
    const core = createFixtureCore({ offlineHost: false });
    const host = core.host("local")!;
    const lease = host.lease({ sessions: ["ses_creator"] });
    expect(host.events.demand().sessions).toContain("ses_creator");
    lease();
    expect(host.events.demand().sessions).not.toContain("ses_creator");
    core.dispose();
  });
});

describe("formatUpdatedAt", () => {
  const now = new Date(2026, 11, 16, 12, 0).getTime();
  test("the clock time today, the weekday within a week, the date after", () => {
    const today = new Date(2026, 11, 16, 9, 5).getTime();
    expect(formatUpdatedAt(today, now)).toBe(formatTimeOfDay(today));
    const lastWeek = new Date(2026, 11, 13, 9, 5).getTime();
    expect(formatUpdatedAt(lastWeek, now)).toBe(`Sun ${formatTimeOfDay(lastWeek)}`);
    const older = new Date(2026, 10, 2, 9, 5).getTime();
    expect(formatUpdatedAt(older, now)).toBe(`Nov 2, ${formatTimeOfDay(older)}`);
  });
});
