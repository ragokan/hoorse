// The Work card's jump registry (INTERFACES.md section 6, H2): jumpToMessage(target) reaches the
// session's mounted stream, a jump to a stream that mounts later waits up to 3 s, and a session with
// no stream answers false after the wait.
//   nsh test src/features/timeline/jump.test.ts
import { describe, expect, test } from "nsh/test";
import {
  isJumpMessage,
  isJumpToolCall,
  jumpToMessage,
  registerStreamEnd,
  registerStreamJumper,
  scrollStreamToEnd,
  STREAM_JUMP_WAIT_MS,
  toolCallIdMatches,
} from "./jump";
import type { StreamItem } from "./logic/stream-types";

const KEY = { hostId: "host-a", sessionId: "ses_jump_1" };

describe("jump registry", () => {
  test("a registered stream receives the jump with its message and call ids", async () => {
    const calls: Array<[string, string | undefined]> = [];
    const off = registerStreamJumper(KEY, async (messageID, callID) => {
      calls.push([messageID, callID]);
      return messageID === "msg_1";
    });
    try {
      expect(await jumpToMessage({ ...KEY, messageID: "msg_1", callID: "call_a" })).toBe(true);
      expect(await jumpToMessage({ ...KEY, messageID: "msg_missing" })).toBe(false);
      expect(calls).toEqual([
        ["msg_1", "call_a"],
        ["msg_missing", undefined],
      ]);
    } finally {
      off();
    }
  });

  test("a stream of another host or session is not the one that receives the jump", async () => {
    let received = 0;
    const off = registerStreamJumper(KEY, async () => {
      received++;
      return true;
    });
    const timer = setTimeout(() => undefined, STREAM_JUMP_WAIT_MS + 50);
    try {
      // No stream for this session: answers false after the wait (not the registered one's true).
      const result = await jumpToMessage({ hostId: "host-a", sessionId: "ses_other", messageID: "msg_1" });
      expect(result).toBe(false);
      expect(received).toBe(0);
    } finally {
      clearTimeout(timer);
      off();
    }
  }, 10_000);

  test("a jump to a stream that mounts later runs when the stream registers", async () => {
    const started = Date.now();
    const pending = jumpToMessage({ ...KEY, messageID: "msg_late", callID: "call_late" });
    let jumped: [string, string | undefined] | undefined;
    // The stream mounts a moment after the jump (a subagent opened in the side panel).
    const timer = setTimeout(() => {
      registerStreamJumper(KEY, async (messageID, callID) => {
        jumped = [messageID, callID];
        return true;
      });
    }, 120);
    try {
      expect(await pending).toBe(true);
      expect(jumped).toEqual(["msg_late", "call_late"]);
      expect(Date.now() - started).toBeLessThan(STREAM_JUMP_WAIT_MS);
    } finally {
      clearTimeout(timer);
    }
  }, 10_000);

  test("a jump with no stream after the wait answers false", async () => {
    const started = Date.now();
    const result = await jumpToMessage({ hostId: "host-nobody", sessionId: "ses_none", messageID: "msg_1" });
    expect(result).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(STREAM_JUMP_WAIT_MS - 50);
  }, 10_000);

  test("a stream that throws or rejects answers false", async () => {
    const off = registerStreamJumper(KEY, async () => {
      throw new Error("load failed");
    });
    try {
      expect(await jumpToMessage({ ...KEY, messageID: "msg_1" })).toBe(false);
    } finally {
      off();
    }
  });

  test("the cleanup unregisters only its own registration", async () => {
    const first = registerStreamJumper(KEY, async () => false);
    const second = registerStreamJumper(KEY, async () => true);
    first(); // A stale cleanup must not remove the newer stream: the jump still reaches `second`.
    expect(await jumpToMessage({ ...KEY, messageID: "msg_1" })).toBe(true);
    second();
    // Both gone: the wait runs out to false rather than throwing.
    expect(await jumpToMessage({ ...KEY, messageID: "msg_1" })).toBe(false);
  }, 10_000);
});

describe("stream end", () => {
  test("scrollStreamToEnd runs the mounted stream's scroll and answers true", () => {
    let scrolls = 0;
    const off = registerStreamEnd(KEY, () => {
      scrolls++;
    });
    try {
      expect(scrollStreamToEnd(KEY.hostId, KEY.sessionId)).toBe(true);
      expect(scrolls).toBe(1);
    } finally {
      off();
    }
  });

  test("a session with no mounted stream answers false and scrolls nothing", () => {
    let scrolls = 0;
    const off = registerStreamEnd(KEY, () => {
      scrolls++;
    });
    try {
      expect(scrollStreamToEnd(KEY.hostId, "ses_other")).toBe(false);
      expect(scrollStreamToEnd("host-b", KEY.sessionId)).toBe(false);
      expect(scrolls).toBe(0);
    } finally {
      off();
    }
  });

  test("the cleanup unregisters only its own end, so a stale cleanup keeps the newer stream", () => {
    let scrolls = 0;
    const first = registerStreamEnd(KEY, () => {});
    const second = registerStreamEnd(KEY, () => {
      scrolls++;
    });
    first(); // A stale cleanup must not remove the newer stream's end.
    expect(scrollStreamToEnd(KEY.hostId, KEY.sessionId)).toBe(true);
    expect(scrolls).toBe(1);
    second();
    expect(scrollStreamToEnd(KEY.hostId, KEY.sessionId)).toBe(false);
  });
});

describe("jump target matching", () => {
  const agentCall = (id: string, messageId: string | undefined, callId: string): StreamItem => ({
    kind: "tool_call",
    id,
    messageId,
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: { callId, name: "needs_user", status: "completed", error: null, detail: { type: "unknown", input: { title: "x" }, output: null } },
    },
  });

  test("the recorded callID matches the stream's tool call id (agent and orchestrator)", () => {
    // A needs_user record stores the tool part's id (context.id); the app's AgentToolCallData.callId is the
    // row id <messageID>:tool:<part id> (core/model/rows.ts), while an orchestrator call is the bare id.
    const call = agentCall("msg_1:tool:call_abc", "msg_1", "msg_1:tool:call_abc");
    expect(isJumpToolCall(call, "msg_1", "call_abc")).toBe(true);
    expect(isJumpToolCall(call, "msg_1", "msg_1:tool:call_abc")).toBe(true);
    expect(isJumpToolCall(call, "msg_2", "call_abc")).toBe(false);
    expect(isJumpToolCall(call, "msg_1", "call_other")).toBe(false);
    const orchestrator: StreamItem = {
      kind: "tool_call",
      id: "msg_1:tool:call_abc",
      messageId: "msg_1",
      timestamp: new Date(0),
      payload: { source: "orchestrator", data: { toolCallId: "call_abc", toolName: "needs_user", arguments: {}, status: "completed" } },
    };
    expect(isJumpToolCall(orchestrator, "msg_1", "call_abc")).toBe(true);
    expect(isJumpToolCall(orchestrator, "msg_2", "call_abc")).toBe(false);
    expect(toolCallIdMatches("msg_1:tool:call_abc", "msg_1", "call_abc")).toBe(true);
    expect(toolCallIdMatches("call_abc", "msg_1", "call_abc")).toBe(true);
    expect(toolCallIdMatches("msg_1:tool:call_abcd", "msg_1", "call_abc")).toBe(false);
  });

  test("a message matches its first row by messageId or by id", () => {
    const row: StreamItem = {
      kind: "assistant_message",
      id: "msg_1:text:0",
      messageId: "msg_1",
      text: "hi",
      timestamp: new Date(0),
    };
    expect(isJumpMessage(row, "msg_1")).toBe(true);
    expect(isJumpMessage(row, "msg_2")).toBe(false);
    expect(isJumpMessage({ ...row, id: "msg_9", messageId: undefined } as StreamItem, "msg_9")).toBe(true);
  });
});
