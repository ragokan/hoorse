// Forking, rewinding, Unarchive's branch and a deleted session over the fixture host, and the
// fixture's `streamTurn` starting its turn with a user message.
import { readyFixtureCore, until } from "../fixtures/test-helpers";
import { afterEach, describe, expect, test } from "nsh/test";
import { fixtureIds, fixtureTransport, disposeFixtureCores } from "../fixtures";
import { FORK_REPLY_UNAVAILABLE, REWIND_INCOMPLETE, RewindIncompleteError } from "../index";
import type { AssistantMessage, MessageInfo } from "../types";
import type { HostStore } from "./host-store";

afterEach(disposeFixtureCores);

async function ready(streamDelayMs = 1, latencyMs = 0) {
  const { core, host } = await readyFixtureCore({ streamDelayMs, latencyMs, offlineHost: false });
  return { core, host, fake: fixtureTransport(core) };
}

async function open(host: HostStore, id: string) {
  const timeline = host.openSession(id);
  await until(() => timeline.state() !== "loading", "the timeline");
  return timeline;
}

const PROMPT = "Run the tests and fix what fails.";
const ofType = <T extends MessageInfo["type"]>(messages: readonly MessageInfo[], type: T) =>
  messages.filter((message) => message.type === type) as Extract<MessageInfo, { type: T }>[];

async function finishedTurn(...args: Parameters<typeof ready>) {
  const { core, host, fake } = await ready(...args);
  const timeline = await open(host, fixtureIds.idle);
  await fake.streamTurn(fixtureIds.idle, { text: "Done." });
  await until(() => timeline.messages().at(-1)?.type === "idle", "the turn");
  const prompt = ofType(timeline.messages(), "user").at(-1)!;
  return { core, host, fake, timeline, prompt };
}

describe("the fixture's streamTurn", () => {
  test("starts its turn with a user message, so the timeline sees it run", async () => {
    const { core, host, fake } = await ready(15);
    const timeline = await open(host, fixtureIds.idle);
    let sawRunning = false;
    const streaming = fake.streamTurn(fixtureIds.idle, { text: "All good." });
    await until(() => (sawRunning ||= timeline.stream().running) && host.sessionStatus(fixtureIds.idle)?.type === "busy", "the turn to run");
    await streaming;
    await until(() => !timeline.stream().running, "the turn to end");
    const tail = timeline.messages().slice(-3);
    expect(tail.map((message) => message.type)).toEqual(["user", "assistant", "idle"]);
    expect(tail[0]).toMatchObject({ type: "user", text: PROMPT });
    expect(sawRunning).toBe(true);
    // `prompt: false` leaves it out (a turn a prompt already started).
    const before = ofType(timeline.messages(), "user").length;
    await fake.streamTurn(fixtureIds.idle, { prompt: false });
    await until(() => timeline.messages().at(-1)?.type === "idle" && ofType(timeline.messages(), "assistant").length >= 2, "the second turn");
    expect(ofType(timeline.messages(), "user").length).toBe(before);
    timeline.release();
  });
});

describe("fork", () => {
  test("forks the session and puts the fork in the catalog", async () => {
    const { core, host, fake } = await ready();
    const fork = await host.fork(fixtureIds.idle);
    expect(host.session(fork.id)?.fork).toMatchObject({ sessionID: fixtureIds.idle });
    expect(fake.forks.at(-1)).toEqual({ sessionID: fixtureIds.idle, before: undefined, forkID: fork.id });
    const forkCall = fake.calls.findLast((call) => call.path === `/api/session/${fixtureIds.idle}/fork`)!;
    expect(forkCall.body).toEqual({});
  });

  test("a reply's Fork keeps the reply's idle record and forks before the next prompt", async () => {
    const { core, host, fake } = await ready();
    const timeline = await open(host, fixtureIds.idle);
    await fake.streamTurn(fixtureIds.idle, { text: "First." });
    await fake.streamTurn(fixtureIds.idle, { text: "Second." });
    await until(() => ofType(timeline.messages(), "idle").length >= 2 && timeline.messages().at(-1)?.type === "idle", "two turns");
    const replies = ofType(timeline.messages(), "assistant").slice(-2) as AssistantMessage[];
    const prompts = ofType(timeline.messages(), "user").slice(-2);
    const first = await host.forkReply(fixtureIds.idle, replies[0]!.id);
    expect(fake.forks.at(-1)?.before).toBe(prompts[1]!.id);
    const forked = await open(host, first.id);
    expect(forked.messages().at(-1)?.type).toBe("idle");
    expect(forked.messages().some((message) => message.id === prompts[1]!.id)).toBe(false);
    await host.forkReply(fixtureIds.idle, replies[1]!.id);
    expect(fake.forks.at(-1)?.before).toBe(undefined);
    await expect(host.forkReply(fixtureIds.idle, "msg_gone")).rejects.toThrow(FORK_REPLY_UNAVAILABLE);
    await expect(host.forkReply(fixtureIds.done, replies[0]!.id)).rejects.toThrow(FORK_REPLY_UNAVAILABLE);
    forked.release();
    timeline.release();
  });

  test("a transcript fork reads the history through the reply with its own page budget", async () => {
    const { core, host, fake } = await ready();
    const timeline = await open(host, fixtureIds.idle);
    await fake.streamTurn(fixtureIds.idle, { text: "First reply." });
    await fake.streamTurn(fixtureIds.idle, { text: "Second reply." });
    await until(() => ofType(timeline.messages(), "idle").length >= 2 && timeline.messages().at(-1)?.type === "idle", "two turns");
    const first = ofType(timeline.messages(), "assistant").at(-2)!;
    fake.messagePageMaxLimit = 50;
    const mark = fake.calls.length;
    const { text, file } = await host.forkTranscript(fixtureIds.idle, first.id, { capturedAt: new Date(0) });
    const limits = fake.calls
      .slice(mark)
      .filter((call) => call.path === `/api/session/${fixtureIds.idle}/message`)
      .map((call) => (call.query as Record<string, string>).limit);
    expect(limits.slice(0, 3)).toEqual(["200", "100", "50"]);
    expect(text.startsWith("<chat-history-summary>\nChat history from a previous Hoorse session.\n")).toBe(true);
    expect(text).toContain(`(${fixtureIds.idle})\nSource host: `);
    const lines = text.split("\n");
    const at = (line: string) => lines.lastIndexOf(line);
    expect(at(`[User] ${PROMPT}`)).toBeGreaterThan(0);
    expect(at("[shell] completed")).toBeGreaterThan(at(`[User] ${PROMPT}`));
    expect(at("[Assistant] First reply.")).toBeGreaterThan(at("[shell] completed"));
    expect(text).not.toContain("Second reply.");
    expect(text.endsWith("[Assistant] First reply.\n</chat-history-summary>")).toBe(true);
    expect(file.name).toBe("Chat history.txt");
    const described = await host.forkTranscript(fixtureIds.idle, first.id, { describeTool: () => ({ displayName: "Shell", summary: "bun test" }) });
    expect(described.text).toContain("[Shell] bun test");
    timeline.release();
  });
});

describe("rewind", () => {
  test("stages and commits a revert to the prompt, then re-reads; the prompt text comes back", async () => {
    const { core, host, fake, timeline, prompt } = await finishedTurn();
    const preceding = timeline.messages()[timeline.messages().findIndex((message) => message.id === prompt.id) - 1]!;
    expect(timeline.latestRewindTarget()).toBe(prompt.id);
    expect(host.canRewind(fixtureIds.idle)).toBe(true);
    const result = await host.rewind(fixtureIds.idle, prompt.id, true);
    expect(result).toEqual({ text: PROMPT, files: [] });
    expect(fake.reverts.at(-1)).toEqual({ sessionID: fixtureIds.idle, messageID: prompt.id, files: true });
    expect(timeline.messages().some((message) => message.id === prompt.id)).toBe(false);
    expect(timeline.messages().at(-1)?.id).toBe(preceding.id);
    expect(timeline.stagedRevert()).toBe(false);
    expect(host.session(fixtureIds.idle)?.revert).toBe(undefined);
    timeline.release();
  });

  // OpenCode 2.5.1 (#68219): a revert committed by another client cuts at the boundary's
  // place; when the boundary is not in the loaded page, or prompts are queued, the client
  // re-reads instead of trusting ID order (queued and automation IDs do not sort).
  const notes = { data: Buffer.from("remember the jitter\n").toString("base64"), mime: "text/plain", name: "notes.txt", source: { type: "inline" as const } };
  const folder = { data: Buffer.from("a.txt").toString("base64"), mime: "application/x-directory", name: "sub", source: { type: "uri" as const, uri: "file:///work/sub" } };

  /** The finished turn's prompt given these files, as the host would list them. */
  async function promptWith(files: unknown[]) {
    const turn = await finishedTurn();
    const timeline = turn.fake.timelines.get(fixtureIds.idle)!;
    turn.fake.timelines.set(fixtureIds.idle, { ...timeline, messages: timeline.messages.map((message) => (message.id === turn.prompt.id ? ({ ...message, files } as MessageInfo) : message)) });
    await turn.timeline.load();
    return turn;
  }

  test("the prompt's attachments come back ready to send, a large one uploaded again and a folder by its URI", async () => {
    const big = { data: Buffer.alloc(300 * 1024, "a").toString("base64"), mime: "text/plain", name: "big.log", source: { type: "uri" as const, uri: "file:///gone/big.log" } };
    const { host, fake, prompt } = await promptWith([notes, folder, big]);
    const rewound = await host.rewind(fixtureIds.idle, prompt.id, false, { attachments: true });
    expect(rewound!.files.map((file) => [file.name, file.mimeType])).toEqual([["notes.txt", "text/plain"], ["sub", "application/x-directory"], ["big.log", "text/plain"]]);
    expect(rewound!.files[0]!.part.uri).toBe(`data:text/plain;base64,${notes.data}`);
    expect(rewound!.files[1]!.part.uri).toBe("file:///work/sub");
    // Sent again as the composer sends a large file: its bytes uploaded to the host now, not the old path.
    expect(fake.uploads.map((upload) => [upload.fileName, upload.size])).toEqual([["big.log", 300 * 1024]]);
    expect(rewound!.files[2]!.part.uri.startsWith("file://")).toBe(true);
    expect(rewound!.files[2]!.part.uri).not.toBe("file:///gone/big.log");
    expect(fake.reverts).toHaveLength(1);
  });

  test("a file that can't be brought back says so and cuts nothing", async () => {
    const { host, fake, timeline, prompt } = await promptWith([notes, { mime: "image/png", name: "gone.png", source: { type: "inline" as const } }]);
    const count = timeline.messages().length;
    await expect(host.rewind(fixtureIds.idle, prompt.id, true, { attachments: true })).rejects.toThrow("Nothing was rewound: gone.png");
    expect(fake.reverts).toEqual([]);
    expect(timeline.messages()).toHaveLength(count);
    // Asked for no attachments (the composer holds a draft), the rewind goes ahead with the text.
    expect(await host.rewind(fixtureIds.idle, prompt.id, false)).toEqual({ text: PROMPT, files: [] });
    expect(fake.reverts).toHaveLength(1);
  });

  test("a stored attachment is read from the host before anything is cut, and a failed read cuts nothing", async () => {
    const hash = "4".repeat(64);
    const shot = { uri: `media:${hash}`, bytes: 6, mime: "image/png", name: "shot.png", source: { type: "inline" as const } };
    const { host, fake, prompt } = await promptWith([shot]);
    await expect(host.rewind(fixtureIds.idle, prompt.id, false, { attachments: true })).rejects.toThrow("Nothing was rewound: Media not found");
    expect(fake.reverts).toEqual([]);
    fake.media.set(hash, { mime: "image/png", data: "c3RvcmVk" });
    const rewound = await host.rewind(fixtureIds.idle, prompt.id, false, { attachments: true });
    expect(rewound!.files.map((file) => [file.name, file.part.uri, file.size])).toEqual([["shot.png", "data:image/png;base64,c3RvcmVk", 6]]);
    const paths = fake.calls.map((call) => call.path);
    expect(paths.lastIndexOf(`/api/experimental/media/${hash}`)).toBeLessThan(paths.indexOf(`/api/session/${fixtureIds.idle}/revert/stage`));
    expect(fake.reverts).toHaveLength(1);
  });

  test("another client's revert to a message outside the loaded page re-reads the session", async () => {
    const { core, host, fake } = await ready();
    const timeline = await open(host, fixtureIds.idle);
    const reads = () =>
      fake.calls.filter((call) => call.method === "GET" && call.path === `/api/session/${fixtureIds.idle}/message`).length;
    const before = reads();
    fake.emit("session.revert.committed", { sessionID: fixtureIds.idle, to: "msg_00000000000000000000missing" });
    await until(() => reads() > before, "the re-read after the revert");
    timeline.release();
  });

  test("another client's revert while a prompt is queued re-reads the inbox", async () => {
    const { core, fake, timeline, prompt } = await finishedTurn();
    timeline.admit({
      id: "msg_aut_queued_1", sessionID: fixtureIds.idle, type: "user", delivery: "queue",
      time: { created: Date.now() }, payload: { text: "Queued elsewhere." },
    } as never);
    await until(() => timeline.inbox().length === 1, "the queued prompt");
    const reads = () =>
      fake.calls.filter((call) => call.method === "GET" && call.path === `/api/session/${fixtureIds.idle}/inbox`).length;
    const before = reads();
    fake.emit("session.revert.committed", { sessionID: fixtureIds.idle, to: prompt.id });
    await until(() => reads() > before, "the inbox re-read after the revert");
    await until(() => timeline.inbox().length === 0, "the settled inbox");
    timeline.release();
  });

  // A chat with no open timeline still has its record re-read after a committed revert
  // outside the added read, so the catalog (and the kept-page seed it validates) settles
  // instead of the removed reducer cut.
  test("a committed revert to a cached session with no open timeline re-reads its record", async () => {
    const { core, host, fake } = await ready();
    void host;
    const reads = () =>
      fake.calls.filter((call) => call.method === "GET" && call.path === `/api/session/${fixtureIds.idle}`).length;
    const before = reads();
    fake.emit("session.revert.committed", { sessionID: fixtureIds.idle, to: "msg_00000000000000000000missing" });
    await until(() => reads() > before, "the session re-read after the cached revert");
  });

  // A committed revert is never applied to the replica; the snapshot
  // re-read replaces messages, inbox and the staged state together. There must be no window
  // where the staged notice is gone while the removed messages (and outline prompts) remain.
  test("another client's committed revert changes staged state and messages together", async () => {
    const { core, host, timeline, prompt } = await finishedTurn();
    await host.api.revertStage(fixtureIds.idle, prompt.id, true);
    await until(() => timeline.stagedRevert(), "the staged revert");
    expect(timeline.messages().some((message) => message.id === prompt.id)).toBe(true);

    await host.api.revertCommit(fixtureIds.idle);
    // Right after the commit event: still staged, still showing the prompt (consistent old state).
    expect(timeline.stagedRevert()).toBe(true);
    expect(timeline.messages().some((message) => message.id === prompt.id)).toBe(true);

    let violated = false;
    const deadline = Date.now() + 3000;
    while (timeline.messages().some((message) => message.id === prompt.id)) {
      if (!timeline.stagedRevert()) violated = true;
      if (Date.now() > deadline) throw new Error("timed out waiting for the re-read to drop the prompt");
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(violated).toBe(false);
    // The same update that dropped the messages cleared the staged state.
    expect(timeline.stagedRevert()).toBe(false);
    expect(host.session(fixtureIds.idle)?.revert).toBeUndefined();
    timeline.release();
  });

  test("a burst of committed reverts coalesces into one re-read", async () => {
    const { core, fake, timeline, prompt } = await finishedTurn();
    const count = (method: string, suffix: string) =>
      fake.calls.filter((call) => call.method === method && call.path === `/api/session/${fixtureIds.idle}${suffix}`).length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    const before = { message: count("GET", "/message"), inbox: count("GET", "/inbox"), session: count("GET", "") };
    for (let i = 0; i < 30; i++) {
      fake.emit("session.revert.committed", { sessionID: fixtureIds.idle, to: prompt.id });
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await until(() => count("GET", "/message") > before.message, "the coalesced re-read");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const reads = {
      message: count("GET", "/message") - before.message,
      inbox: count("GET", "/inbox") - before.inbox,
      session: count("GET", "") - before.session,
    };
    expect(reads.message).toBe(1);
    expect(reads.inbox).toBe(1);
    expect(reads.session).toBe(1);
    timeline.release();
  });

  // The send's reply is shown through `timeline.admit`. When the prompt's delivery event lands first (over a phone
  // link the events can beat the reply), the late reply must not put the delivered prompt back in the inbox:
  // `host.rewind` skips queued prompts, so its rewind would do nothing.
  test("a send reply that lands after the prompt was delivered does not queue it again, and it still rewinds", async () => {
    const { core, host, fake, timeline, prompt } = await finishedTurn();
    expect(timeline.inbox().map((item) => item.id)).not.toContain(prompt.id);
    timeline.admit({
      id: prompt.id,
      sessionID: fixtureIds.idle,
      time: { created: Date.now() },
      delivery: "queue",
      type: "user",
      payload: { text: PROMPT },
    } as never);
    expect(timeline.inbox().map((item) => item.id)).not.toContain(prompt.id);
    expect(timeline.messages().filter((message) => message.id === prompt.id)).toHaveLength(1);
    expect(await host.rewind(fixtureIds.idle, prompt.id, false)).toEqual({ text: PROMPT, files: [] });
    expect(fake.reverts.at(-1)).toEqual({ sessionID: fixtureIds.idle, messageID: prompt.id, files: false });
    timeline.release();
  });

  // A superseded load must not strand the stage: at 50 ms latency the 30 ms repair timer
  // starts a second load that aborts the rewind's own load, whose successor captures the same
  // unmet commit seq and clears the stage when it lands.
  test("a local rewind at 50 ms latency still clears the stage on timeline and host record", async () => {
    const { core, host, timeline, prompt } = await finishedTurn(1, 50);
    const result = await host.rewind(fixtureIds.idle, prompt.id, true);
    expect(result).toEqual({ text: PROMPT, files: [] });
    await until(
      () => !timeline.stagedRevert() && host.session(fixtureIds.idle)?.revert === undefined,
      "the stage cleared after the superseded load",
      2000,
    );
    expect(timeline.messages().some((message) => message.id === prompt.id)).toBe(false);
    timeline.release();
  });

  // Released mid-load (the repair load is in flight, nothing has landed): dispose must queue
  // the record re-read so the catalog stage still clears.
  test("releasing the timeline mid-load still clears the catalog stage", async () => {
    const { core, host, timeline, prompt } = await finishedTurn(1, 80);
    await host.api.revertStage(fixtureIds.idle, prompt.id, true);
    await until(() => timeline.stagedRevert(), "the staged revert");
    await host.api.revertCommit(fixtureIds.idle);
    await new Promise((resolve) => setTimeout(resolve, 60));
    timeline.release();
    await until(() => host.session(fixtureIds.idle)?.revert === undefined, "the catalog stage cleared", 3000);
  });

  // A session-record read landing while the repair load is in flight must not clear the stage
  // early (preservingPendingRevert), and the landing is followed by a fresh record read.
  test("a record read landing mid-load keeps the stage until the load lands, then re-reads", async () => {
    const { core, host, fake, timeline, prompt } = await finishedTurn(1, 80);
    await host.api.revertStage(fixtureIds.idle, prompt.id, true);
    await until(() => timeline.stagedRevert(), "the staged revert");
    const sessionReads = () =>
      fake.calls.filter((call) => call.method === "GET" && call.path === `/api/session/${fixtureIds.idle}`).length;
    const commit = host.api.revertCommit(fixtureIds.idle);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const before = sessionReads();
    const recordRead = host.refreshSessionNow(fixtureIds.idle);
    await new Promise((resolve) => setTimeout(resolve, 130));
    expect(timeline.stagedRevert()).toBe(true);
    expect(timeline.messages().some((message) => message.id === prompt.id)).toBe(true);
    await Promise.all([commit, recordRead]);
    await until(
      () => !timeline.stagedRevert() && !timeline.messages().some((message) => message.id === prompt.id),
      "the stage and messages cleared together",
      3000,
    );
    await until(() => sessionReads() > before + 1, "the post-landing record read", 3000);
    timeline.release();
  });

  // A stage set right after a commit, before the re-read lands, is wiped by that landing but
  // restored by the post-landing record re-read: the final state is staged at the new boundary.
  test("a stage set right after a commit self-heals from the post-landing record re-read", async () => {
    const { core, host, fake } = await ready(1, 80);
    const timeline = await open(host, fixtureIds.idle);
    await fake.streamTurn(fixtureIds.idle, { text: "Done." });
    await until(() => timeline.messages().at(-1)?.type === "idle", "the turn");
    const prompts = ofType(timeline.messages(), "user");
    const boundary = prompts.at(-1)!;
    const earlier = prompts.at(-2)!;
    await host.api.revertStage(fixtureIds.idle, boundary.id, true);
    await until(() => timeline.stagedRevert(), "the staged revert");
    // Commit the boundary, and stage the earlier prompt right behind it, before any landing.
    const commit = host.api.revertCommit(fixtureIds.idle);
    const restage = host.api.revertStage(fixtureIds.idle, earlier.id, true);
    await Promise.all([commit, restage]);
    await until(
      () => !timeline.messages().some((message) => message.id === boundary.id),
      "the committed re-read landing",
      3000,
    );
    await until(
      () =>
        timeline.stagedRevert() &&
        (host.session(fixtureIds.idle)?.revert as { messageID?: string } | undefined)?.messageID === earlier.id,
      "the new stage restored by the post-landing re-read",
      3000,
    );
    expect(timeline.messages().some((message) => message.id === boundary.id)).toBe(false);
    expect(timeline.messages().some((message) => message.id === earlier.id)).toBe(true);
    timeline.release();
  });
  test("does nothing for a reply, an unknown message or while a turn runs", async () => {
    const { core, host, fake } = await ready(15);
    const timeline = await open(host, fixtureIds.idle);
    await fake.streamTurn(fixtureIds.idle, { text: "Done." });
    await until(() => timeline.messages().at(-1)?.type === "idle", "the turn");
    const reply = ofType(timeline.messages(), "assistant").at(-1)!;
    const prompt = ofType(timeline.messages(), "user").at(-1)!;
    expect(await host.rewind(fixtureIds.idle, reply.id, false)).toBe(null);
    expect(await host.rewind(fixtureIds.idle, "msg_unknown", false)).toBe(null);
    const streaming = fake.streamTurn(fixtureIds.idle, { prompt: false });
    await until(() => host.sessionStatus(fixtureIds.idle)?.type === "busy", "the turn to run");
    expect(host.canRewind(fixtureIds.idle)).toBe(false);
    expect(await host.rewind(fixtureIds.idle, prompt.id, false)).toBe(null);
    await streaming;
    expect(fake.reverts.length).toBe(0);
    timeline.release();
  });

  test("a failed commit leaves the stage and asks to choose the message again", async () => {
    const { core, host, fake, timeline, prompt } = await finishedTurn();
    fake.failures.set(`POST /api/session/${fixtureIds.idle}/revert/commit`, new Error("commit refused"));
    const error = await host.rewind(fixtureIds.idle, prompt.id, false).catch((caught: unknown) => caught);
    expect(error instanceof RewindIncompleteError).toBe(true);
    expect((error as Error).message).toBe(REWIND_INCOMPLETE);
    expect(((error as RewindIncompleteError).cause as Error).message).toBe("commit refused");
    await until(() => timeline.stagedRevert(), "the staged revert");
    expect(fake.calls.some((call) => call.method === "DELETE" && call.path.endsWith("/revert"))).toBe(false);
    timeline.release();
  });
});

describe("notFound", () => {
  test("a session the host does not have, and one deleted while open", async () => {
    const { core, host } = await ready();
    const missing = await open(host, "ses_fx_missing");
    expect(missing.state()).toBe("error");
    expect(missing.notFound()).toBe(true);
    expect(missing.error()).toBe("This session no longer exists.");
    const timeline = await open(host, fixtureIds.notes);
    expect(timeline.notFound()).toBe(false);
    await host.deleteSession(fixtureIds.notes);
    await until(() => timeline.notFound(), "notFound after the delete");
    expect(timeline.state()).toBe("error");
    missing.release();
    timeline.release();
  });

  test("other failures are not notFound", async () => {
    const { core, host, fake } = await ready();
    fake.failures.set(`GET /api/session/${fixtureIds.notes}/message`, new Error("offline"));
    const timeline = await open(host, fixtureIds.notes);
    expect(timeline.state()).toBe("error");
    expect(timeline.notFound()).toBe(false);
    fake.failures.clear();
    await timeline.load();
    expect(timeline.state()).toBe("ready");
    timeline.release();
  });
});

const FIXTURE_ARCHIVED: string[] = [fixtureIds.archived, fixtureIds.archivedDone, fixtureIds.archivedFailed, fixtureIds.archivedChild];

describe("Unarchive's branch", () => {
  // What the archive takes: the children the branch archives now. The fixture's archived child is part of the branch too.
  const children: string[] = [fixtureIds.childDone, fixtureIds.childRunning].sort();
  const branchIDs: string[] = [fixtureIds.archivedChild, ...children].sort();
  test("archiving takes the branch; Unarchive reads it and restores the session, then each child", async () => {
    const { core, host, fake } = await ready();
    expect(await host.archiveBranch(fixtureIds.parent, () => true)).toBe(true);
    expect([...fake.archived.keys()].filter((id) => !FIXTURE_ARCHIVED.includes(id)).sort()).toEqual([fixtureIds.parent, ...children].sort());
    const branch = await host.archivedBranch(fixtureIds.parent);
    expect(branch?.session.id).toBe(fixtureIds.parent);
    expect(branch?.children.map((child) => child.session.id).sort()).toEqual(branchIDs);
    expect(await host.archivedBranch(fixtureIds.idle)).toBe(undefined);
    const restored: string[] = [];
    await host.unarchiveBranch(fixtureIds.parent, (id) => restored.push(id));
    expect(restored[0]).toBe(fixtureIds.parent);
    expect(restored.slice(1).sort()).toEqual(branchIDs);
    await until(() => [fixtureIds.parent, ...branchIDs].every((id) => host.session(id) && !host.session(id)!.time.archived), "the branch back");
    expect(fake.archived.has(fixtureIds.parent)).toBe(false);
  });

  test("a child's failure ends the walk after the session is back", async () => {
    const { core, host, fake } = await ready();
    await host.loadArchived();
    await host.archiveBranch(fixtureIds.parent, () => true);
    const restored: string[] = [];
    const error = await host
      .unarchiveBranch(fixtureIds.parent, (id) => {
        restored.push(id);
        fake.failures.set("POST /api/rpc/opencode-improved/sessions.unarchive", new Error("child refused"));
      })
      .catch((caught: unknown) => caught);
    expect((error as Error).message).toBe("child refused");
    expect(restored).toEqual([fixtureIds.parent]);
    await until(() => !!host.session(fixtureIds.parent), "the session back");
    expect((host.archivedSessions() ?? []).map((info) => info.id).filter((id) => children.includes(id)).sort()).toEqual(children);
  });

  test("a session missing from a failed archive read is restored alone", async () => {
    const { core, host, fake } = await ready();
    fake.failures.set("GET /api/session", new Error("archive unreadable"));
    const restored: string[] = [];
    await host.unarchiveBranch(fixtureIds.archived, (id) => restored.push(id));
    fake.failures.clear();
    expect(restored).toEqual([fixtureIds.archived]);
    expect(fake.archived.has(fixtureIds.archived)).toBe(false);
  });
});