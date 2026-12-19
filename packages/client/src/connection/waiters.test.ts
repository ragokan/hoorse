import { expect, spyOn, test } from "bun:test";
import type { SessionOutboundMessage } from "@hoorse/protocol/messages";
import { MessageWaiters } from "./waiters.js";

const message: SessionOutboundMessage = {
  type: "pong",
  payload: { requestId: "ping_1", serverReceivedAt: 1, serverSentAt: 2 },
};

function waiters() {
  return new MessageWaiters({
    timeoutError: (text) => new Error(text),
    asConnectionLost: (error) => error,
  });
}

test("resolving with no waiters allocates no snapshot", () => {
  const subject = waiters();
  const from = spyOn(Array, "from");
  let calls = 0;
  try {
    subject.resolve(message);
  } finally {
    calls = from.mock.calls.length;
    from.mockRestore();
  }
  expect(calls).toBe(0);
});

test("failing a request with no waiters allocates no snapshot", () => {
  const subject = waiters();
  const from = spyOn(Array, "from");
  let calls = 0;
  try {
    subject.failForRequestId("missing", new Error("gone"));
  } finally {
    calls = from.mock.calls.length;
    from.mockRestore();
  }
  expect(calls).toBe(0);
});

test("resolves a matching waiter and fails one by request id", async () => {
  const subject = waiters();
  const matched = subject.wait<string>(() => "matched", 0);
  const failed = subject.wait<string>(() => null, 0, { requestId: "req_1" });
  subject.resolve(message);
  expect(await matched.promise).toBe("matched");
  subject.failForRequestId("req_1", new Error("gone"));
  await expect(failed.promise).rejects.toThrow("gone");
});
