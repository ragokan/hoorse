import { expect, test } from "bun:test";
import {
  GENUI_TICK_ERRORS,
  genuiTickResponse,
  genuiTickedMessage,
  isGenuiTickInput,
  parseGenuiTickInput,
  persistGenuiTick,
  type GenuiDaemonDeps,
  type GenuiMessage,
} from "./ticks";

function deps(
  overrides: Partial<GenuiDaemonDeps> = {},
  messages: GenuiMessage[] = [
    {
      id: "msg_1",
      metadata: { trustme: { author: "alex" }, other: 1 },
      content: [{ id: "prt_1", type: "tool" }],
    },
  ],
) {
  const written: { sessionId: string; messageId: string; metadata: Record<string, unknown> }[] = [];
  const emitted: unknown[] = [];
  const value: GenuiDaemonDeps = {
    messages: async () => messages,
    updateMessageMetadata: async (input) => {
      written.push({
        sessionId: input.sessionId,
        messageId: input.messageId,
        metadata: input.metadata,
      });
    },
    emitTicked: (event) => {
      emitted.push(event);
    },
    ...overrides,
  };
  return { value, written, emitted };
}

test("a tick is stored in the message's trustme annotation without losing author or other metadata and broadcast", async () => {
  const { value, written, emitted } = deps();
  const outcome = await persistGenuiTick(value, {
    sessionId: "ses_1",
    partId: "prt_1",
    key: "/items/~id=milk/done",
    checked: true,
  });
  expect(outcome).toEqual({
    ok: true,
    event: { sessionId: "ses_1", partId: "prt_1", key: "/items/~id=milk/done", checked: true },
  });
  expect(written).toEqual([
    {
      sessionId: "ses_1",
      messageId: "msg_1",
      metadata: {
        trustme: { author: "alex", ticks: { prt_1: { "/items/~id=milk/done": true } } },
        other: 1,
      },
    },
  ]);
  expect(emitted).toEqual([
    { sessionId: "ses_1", partId: "prt_1", key: "/items/~id=milk/done", checked: true },
  ]);
});

test("a second tick on the same part keeps the first", async () => {
  const messages: GenuiMessage[] = [
    {
      id: "msg_1",
      metadata: { trustme: { ticks: { prt_1: { a: true } } } },
      content: [{ id: "prt_1", type: "tool" }],
    },
  ];
  const { value, written } = deps({}, messages);
  await persistGenuiTick(value, { sessionId: "ses_1", partId: "prt_1", key: "b", checked: false });
  expect(written[0]?.metadata).toEqual({ trustme: { ticks: { prt_1: { a: true, b: false } } } });
});

test("bad input, a missing part and a failed write are refused with stable codes and no broadcast", async () => {
  const { value, emitted } = deps();
  expect(
    await persistGenuiTick(value, { sessionId: "", partId: "p", key: "k", checked: true }),
  ).toEqual({
    ok: false,
    code: "bad_request",
    message: GENUI_TICK_ERRORS.bad_request,
  });
  expect(await persistGenuiTick(value, null)).toMatchObject({ ok: false, code: "bad_request" });
  expect(
    await persistGenuiTick(value, {
      sessionId: "ses_1",
      partId: "prt_404",
      key: "k",
      checked: true,
    }),
  ).toEqual({ ok: false, code: "part_not_found", message: GENUI_TICK_ERRORS.part_not_found });
  expect(emitted).toEqual([]);
  const failing = deps({
    updateMessageMetadata: async () => {
      throw new Error("disk full");
    },
  });
  expect(
    await persistGenuiTick(failing.value, {
      sessionId: "ses_1",
      partId: "prt_1",
      key: "k",
      checked: true,
    }),
  ).toEqual({
    ok: false,
    code: "message_unavailable",
    message: GENUI_TICK_ERRORS.message_unavailable,
  });
  expect(failing.emitted).toEqual([]);
  const offline = deps({
    messages: async () => {
      throw new Error("no connection");
    },
  });
  expect(
    await persistGenuiTick(offline.value, {
      sessionId: "ses_1",
      partId: "prt_1",
      key: "k",
      checked: true,
    }),
  ).toMatchObject({ ok: false, code: "message_unavailable" });
});

test("a failed broadcast does not undo the stored tick", async () => {
  const { value, written } = deps({
    emitTicked: () => {
      throw new Error("socket closed");
    },
  });
  const outcome = await persistGenuiTick(value, {
    sessionId: "ses_1",
    partId: "prt_1",
    key: "k",
    checked: true,
  });
  expect(outcome.ok).toBe(true);
  expect(written).toHaveLength(1);
});

test("the tick input parser and wire messages match the contract", () => {
  const parsed = parseGenuiTickInput({
    sessionId: "s",
    partId: "p",
    key: "k",
    checked: false,
    extra: 1,
  });
  expect(parsed).toEqual({ sessionId: "s", partId: "p", key: "k", checked: false });
  expect(isGenuiTickInput(parsed as never)).toBe(true);
  expect(parseGenuiTickInput({ sessionId: "s", partId: "p", key: "k", checked: "yes" })).toBe(
    "bad_request",
  );
  expect(genuiTickResponse("r1")).toEqual({
    type: "trustme.genui.tick.response",
    payload: { requestId: "r1" },
  });
  expect(genuiTickedMessage({ sessionId: "s", partId: "p", key: "k", checked: true })).toEqual({
    type: "trustme.genui.ticked",
    payload: { sessionId: "s", partId: "p", key: "k", checked: true },
  });
});
