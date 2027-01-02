// Fork and rewind rules.
import { describe, expect, test } from "nsh/test";
import { ApiError, type Page } from "../api";
import type { MessageInfo, SessionInfo } from "../types";
import type { StreamItem } from "./chat-types";
import {
  FORK_REPLY_UNAVAILABLE,
  ForkTranscriptError,
  MAX_TRANSCRIPT_BYTES,
  buildForkTranscript,
  createMessagePageReader,
  forkBefore,
  transcriptEntries,
  transcriptPromptFile,
  type MessagePageRequest,
} from "./fork";
import {
  REWIND_INCOMPLETE,
  RewindIncompleteError,
  canOfferLatestRewind,
  latestRewindTarget,
  rewindConfirmation,
  sessionIsRunning,
} from "./rewind";

const user = (id: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ id, type: "user", text, time: { created: 1 }, ...extra }) as MessageInfo;
const assistant = (id: string, content: unknown[]) =>
  ({ id, type: "assistant", agent: "build", model: { providerID: "p", id: "m" }, content, time: { created: 1 } }) as MessageInfo;
const idle = (id: string) => ({ id, type: "idle", outcome: "succeeded", time: { created: 1 } }) as MessageInfo;
const session = { id: "ses_a", title: "Loop bounds", location: { directory: "/w/app" }, time: { created: 1, updated: 1 } } as SessionInfo;

describe("forkBefore", () => {
  const types: Record<string, string> = { u1: "user", a1: "assistant", i1: "idle", u2: "user", a2: "assistant", i2: "idle" };
  const ids = Object.keys(types);
  const type = (id: string) => types[id];
  test("keeps the reply's closing idle record in the fork", () => {
    expect(forkBefore(ids, "a1", type)).toBe("u2");
  });
  test("forks the whole session through the last reply", () => {
    expect(forkBefore(ids, "a2", type)).toBe(undefined);
  });
  test("a successor that is not idle is the boundary", () => {
    expect(forkBefore(["a1", "u2"], "a1", (id) => (id === "a1" ? "assistant" : "user"))).toBe("u2");
  });
  test("a reply that is not loaded is refused", () => {
    expect(() => forkBefore(ids, "gone", type)).toThrow(FORK_REPLY_UNAVAILABLE);
  });
});

describe("transcript entries", () => {
  test("each message type reads as the app writes it", () => {
    expect(transcriptEntries(user("u", "  Fix it  ", { files: [{ name: "a.png" }, {}] }), "/w")).toEqual([
      "[User] Fix it",
      "[Attachment: a.png]",
      "[Attachment: File]",
    ]);
    expect(transcriptEntries(user("u", " ", { metadata: { hoorseMessageTooLarge: true } }), "/w")).toEqual(["[Message too large to include]"]);
    expect(transcriptEntries({ id: "c", type: "compaction", reason: "auto", status: "completed", summary: "s", time: { created: 1 } } as MessageInfo, "/w")).toEqual(["[Compacted]"]);
    expect(transcriptEntries({ id: "s", type: "shell", shellID: "x", command: "bun   test\n", status: "exited", time: { created: 1 } } as MessageInfo, "/w")).toEqual(["[Shell] bun test"]);
    expect(transcriptEntries({ id: "k", type: "skill", skill: "x", name: "review", text: "", time: { created: 1 } } as MessageInfo, "/w")).toEqual(["[Skill] review"]);
    expect(transcriptEntries(idle("i"), "/w")).toEqual([]);
  });
  test("another chat's message is not written as the user's", () => {
    const message = user("p", "Rebase first", { metadata: { sessionOrigin: { sessionID: "ses_other" } } });
    expect(transcriptEntries(message, "/w")).toEqual(["[Another chat] Rebase first"]);
  });

  test("assistant parts keep their order; tools use the describer", () => {
    const tool = { type: "tool", id: "t", name: "shell", state: { status: "error", input: {}, error: { type: "x", message: "m" } }, time: { created: 1 } };
    const message = assistant("a", [{ type: "reasoning", text: "hm" }, tool, { type: "text", text: " Done. " }, { type: "text", text: " " }]);
    expect(transcriptEntries(message, "/w")).toEqual(["[shell] error", "[Assistant] Done."]);
    const described = transcriptEntries(message, "/w", (_tool, cwd) => ({ displayName: "Shell", summary: `bun test in ${cwd}`, errorText: "exit   1" }));
    expect(described[0]).toBe("[Shell] bun test in /w\n[Error] exit 1");
  });
});

function pages(messages: MessageInfo[], size = 2) {
  // Newest first, like `message.list` with order "desc".
  const desc = [...messages].reverse();
  const calls: MessagePageRequest[] = [];
  const read = async (request: MessagePageRequest): Promise<Page<MessageInfo>> => {
    calls.push(request);
    const from = request.cursor ? Number(request.cursor) : 0;
    const take = Math.min(size, request.limit ?? size);
    const next = from + take < desc.length ? String(from + take) : undefined;
    return { data: desc.slice(from, from + take), cursor: next ? { next } : {} } as Page<MessageInfo>;
  };
  return { read, calls };
}

describe("buildForkTranscript", () => {
  const history = [user("u1", "First"), assistant("a1", [{ type: "text", text: "One" }]), idle("i1"), user("u2", "Second"), assistant("a2", [{ type: "text", text: "Two" }])];
  const at = new Date(Date.UTC(2026, 11, 6, 12));
  test("the conversation through the reply, oldest first, across pages", async () => {
    const { read, calls } = pages(history);
    const text = await buildForkTranscript({ session, hostLabel: "Mac", through: "a1", capturedAt: at, hasMessage: () => true, read });
    expect(text).toBe(
      [
        "<chat-history-summary>",
        "Chat history from a previous Hoorse session.",
        "Source session: Loop bounds (ses_a)",
        "Source host: Mac",
        "Source directory: /w/app",
        "Captured at: 2026-12-06T12:00:00.000Z",
        "",
        "[User] First",
        "[Assistant] One",
        "</chat-history-summary>",
      ].join("\n"),
    );
    expect(calls[0]).toEqual({ sessionID: "ses_a", limit: 200, order: "desc" });
    expect(calls[1]).toEqual({ sessionID: "ses_a", limit: 200, cursor: "2" });
  });
  test("refuses a reply the chat or the history no longer has, and an empty one", async () => {
    const { read } = pages(history);
    await expect(buildForkTranscript({ session, hostLabel: "Mac", through: "a1", capturedAt: at, hasMessage: () => false, read })).rejects.toThrow(FORK_REPLY_UNAVAILABLE);
    await expect(buildForkTranscript({ session, hostLabel: "Mac", through: "zz", capturedAt: at, hasMessage: () => true, read })).rejects.toThrow(FORK_REPLY_UNAVAILABLE);
    const blank = pages([idle("i0")]);
    await expect(buildForkTranscript({ session, hostLabel: "Mac", through: "i0", capturedAt: at, hasMessage: () => true, read: blank.read })).rejects.toThrow(
      "There is no conversation to attach.",
    );
    const error = await buildForkTranscript({ session, hostLabel: "Mac", through: "zz", capturedAt: at, hasMessage: () => true, read }).catch((e) => e);
    expect(error instanceof ForkTranscriptError).toBe(true);
  });
  test("keeps the newest within the byte budget and marks what it left out", async () => {
    const big = "x".repeat(MAX_TRANSCRIPT_BYTES);
    const { read } = pages([user("u0", "Old"), assistant("a0", [{ type: "text", text: big }])]);
    const text = await buildForkTranscript({ session, hostLabel: "Mac", through: "a0", capturedAt: at, hasMessage: () => true, read });
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_TRANSCRIPT_BYTES);
    expect(text).toContain("[Earlier chat history omitted]\n[Assistant] x");
    expect(text).toContain("\n[Message truncated]\n");
    expect(text).not.toContain("[User] Old");
  });
  test("its file is an inline Chat history.txt", async () => {
    const file = await transcriptPromptFile("hello", "Loop bounds");
    expect(file).toMatchObject({ name: "Chat history.txt", mimeType: "text/plain", size: 5, subtitle: "Loop bounds" });
    expect(file.part.uri.startsWith("data:text/plain;base64,")).toBe(true);
  });
});

describe("createMessagePageReader", () => {
  test("halves a too-large page and remembers the budget; rethrows at one", async () => {
    const limits: number[] = [];
    const tooLarge = () => new ApiError("too large", 0, "too_large");
    const read = createMessagePageReader(async (request) => {
      limits.push(request.limit!);
      if (request.limit! > 40) throw tooLarge();
      return { data: [], cursor: {} } as Page<MessageInfo>;
    });
    await read({ sessionID: "s", limit: 200 });
    expect(limits).toEqual([200, 100, 50, 25]);
    limits.length = 0;
    await read({ sessionID: "s", limit: 200 });
    expect(limits).toEqual([25]);
    const never = createMessagePageReader(async () => {
      throw tooLarge();
    });
    await expect(never({ sessionID: "t", limit: 4 })).rejects.toThrow("too large");
    const other = createMessagePageReader(async () => {
      throw new ApiError("nope", 500);
    });
    await expect(other({ sessionID: "u" })).rejects.toThrow("nope");
  });
});

describe("rewind rules", () => {
  const item = (messageId: string, extra: Record<string, unknown> = {}) =>
    ({ kind: "user_message", id: messageId, messageId, text: "Fix it", timestamp: new Date(0), ...extra }) as StreamItem;
  const reply = { kind: "assistant_message", id: "a", messageId: "a", text: "ok", timestamp: new Date(0) } as StreamItem;
  test("the latest turn is the newest prompt, head first; not a sub-agent's, an automation's or a blank one", () => {
    expect(latestRewindTarget([item("u1")], [item("u2"), reply])).toBe("u2");
    expect(latestRewindTarget([item("u1"), reply], [reply])).toBe("u1");
    expect(latestRewindTarget([item("u1", { agentEvent: "completed" })], [])).toBe(undefined);
    expect(latestRewindTarget([item("u1", { automationLabel: "Nightly" })], [])).toBe(undefined);
    expect(latestRewindTarget([item("u1", { text: "  " })], [])).toBe(undefined);
    expect(latestRewindTarget([], [])).toBe(undefined);
    // A prompt of only attachments has something to bring back.
    expect(latestRewindTarget([item("u1", { text: "", images: [{ uri: "data:image/png;base64,AA==", name: "a.png" }] })], [])).toBe("u1");
    expect(latestRewindTarget([item("u1", { text: " ", attachments: [{ type: "uploaded_file", fileName: "a.log", mimeType: "text/plain", size: 1 }] })], [])).toBe("u1");
  });
  test("the confirmation and the incomplete-rewind error", () => {
    expect(rewindConfirmation(true).title).toBe("Rewind latest turn and files?");
    expect(rewindConfirmation(false)).toMatchObject({ title: "Rewind latest turn?", message: "This action cannot be undone.", confirmLabel: "Rewind" });
    expect(canOfferLatestRewind(true, false, false)).toBe(true);
    expect(canOfferLatestRewind(undefined, false, false) || canOfferLatestRewind(true, true, false) || canOfferLatestRewind(true, false, true)).toBe(false);
    expect([sessionIsRunning({ type: "busy" }), sessionIsRunning({ type: "retry", attempt: 1, next: 0, message: "" }), sessionIsRunning({ type: "idle" }), sessionIsRunning(undefined)]).toEqual([true, true, false, false]);
    const error = new RewindIncompleteError(new Error("commit"));
    expect(error.message).toBe(REWIND_INCOMPLETE);
    expect((error.cause as Error).message).toBe("commit");
  });
});