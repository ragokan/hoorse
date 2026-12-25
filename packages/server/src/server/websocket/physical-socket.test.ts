import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  BunPhysicalSocket,
  APPLICATION_SOCKET_LEASE_MS,
  ApplicationSocketLease,
  MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
  sendPhysicalFrame,
  sendPhysicalFrameAndWait,
} from "./physical-socket.js";
import { TextFrameStreamReader } from "@hoorse/protocol/binary-frames/compressed-text-stream";

type RawSocket = ConstructorParameters<typeof BunPhysicalSocket>[0];

/** A Bun socket that is open, empty and accepts every frame, but for what a test says. */
const fakeRaw = (parts: Partial<RawSocket> = {}): RawSocket => ({
  readyState: 1,
  getBufferedAmount: () => 0,
  send: () => 1,
  close: () => {},
  terminate: () => {},
  ...parts,
});

test("sockets remain exempt until they send an application ping", () => {
  let now = 0;
  const lease = new ApplicationSocketLease<object>(() => now);
  const legacySocket = {};
  now = APPLICATION_SOCKET_LEASE_MS * 10;

  expect(lease.listExpired()).toEqual([]);
  lease.renew(legacySocket);
  expect(lease.listExpired()).toEqual([]);
});

test("inbound activity renews a claimed lease", () => {
  let now = 0;
  const lease = new ApplicationSocketLease<object>(() => now);
  const applicationSocket = {};
  lease.claim(applicationSocket);

  now = APPLICATION_SOCKET_LEASE_MS - 1;
  lease.renew(applicationSocket);
  now += APPLICATION_SOCKET_LEASE_MS - 1;
  expect(lease.listExpired()).toEqual([]);

  now += 1;
  expect(lease.listExpired()).toEqual([applicationSocket]);
  lease.release(applicationSocket);
  expect(lease.listExpired()).toEqual([]);
});

test("inbound age follows claimed activity and is unknown after release or clear", () => {
  let now = 0;
  const lease = new ApplicationSocketLease<object>(() => now);
  const socket = {};
  expect(lease.inboundAgeMs(socket)).toBeNull();
  lease.claim(socket);
  now = 12_000;
  expect(lease.inboundAgeMs(socket)).toBe(12_000);
  lease.renew(socket);
  now += 25;
  expect(lease.inboundAgeMs(socket)).toBe(25);
  lease.release(socket);
  expect(lease.inboundAgeMs(socket)).toBeNull();
  lease.claim(socket);
  lease.clear();
  expect(lease.inboundAgeMs(socket)).toBeNull();
});

test("the shared physical send boundary leaves the backpressure bound to Bun", () => {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  const socket = {
    readyState: 1,
    // Over the limit Bun drops a send itself (it answers 0); nothing here counts bytes first.
    bufferedAmount: MAX_PHYSICAL_SOCKET_BUFFERED_BYTES - 1,
    send: (data: string | Uint8Array | ArrayBuffer) => sent.push(data),
  };

  const accepted = sendPhysicalFrame({ socket, frame: new Uint8Array(2) });

  expect(accepted).toBe(true);
  expect(sent).toHaveLength(1);
});

test("the awaitable physical send waits for Bun backpressure to drain", async () => {
  let drain: (() => void) | undefined;
  const socket = {
    readyState: 1,
    send: () => -1,
    waitForDrain: () =>
      new Promise<void>((resolve) => {
        drain = resolve;
      }),
  };
  let completed = false;
  const sending = sendPhysicalFrameAndWait({ socket, frame: "frame" }).then(() => {
    return (completed = true);
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(completed).toBe(false);
  drain?.();
  await sending;
  expect(completed).toBe(true);
});

test("a dropped Bun frame is rejected at both send boundaries", async () => {
  const params = { socket: { readyState: 1, send: () => 0 }, frame: "frame" };
  expect(sendPhysicalFrame(params)).toBe(false);
  expect(await sendPhysicalFrameAndWait(params)).toBe(false);
});

test("virtual host sends still await their asynchronous completion", async () => {
  let complete: (() => void) | undefined;
  const socket = {
    readyState: 1,
    send: () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  };
  let done = false;
  const pending = sendPhysicalFrameAndWait({ socket, frame: "virtual" }).then(() => {
    return (done = true);
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(done).toBe(false);
  complete?.();
  await pending;
  expect(done).toBe(true);
});

test("concurrent backpressure waiters share one pending drain", async () => {
  const socket = new BunPhysicalSocket(fakeRaw({ getBufferedAmount: () => 1024 }));
  const waiting = Array.from({ length: 20 }, () => socket.waitForDrain());
  expect(new Set(waiting).size).toBe(1);
  socket.handleDrain();
  await Promise.all(waiting);
  // The next wait is a new one.
  const next = socket.waitForDrain();
  expect(next).not.toBe(waiting[0]);
  const disconnected = Promise.allSettled([next, socket.waitForDrain()]);
  socket.handleClose(1006, "");
  expect((await disconnected).every((result) => result.status === "rejected")).toBe(true);
});

test("a close or error nobody listens for is ignored, and a close settles `closed`", async () => {
  const socket = new BunPhysicalSocket(fakeRaw({ getBufferedAmount: () => 1 }));
  const pending = socket.waitForDrain();
  socket.handleError(new Error("boom"));
  await expect(pending).rejects.toThrow("boom");
  const events: unknown[] = [];
  socket.onMessage = (data) => events.push(["message", data]);
  socket.onClose = (code, reason) => events.push(["close", code, reason]);
  socket.onError = (error) =>
    events.push(["error", error instanceof Error ? error.message : undefined]);
  socket.onMessage("hello");
  socket.handleError(new Error("boom"));
  socket.handleClose(1006, "gone");
  await socket.closed;
  expect(events).toEqual([
    ["message", "hello"],
    ["error", "boom"],
    ["close", 1006, "gone"],
  ]);
});

test("physical compression applies only to text of at least 8 KiB", () => {
  const compressed: (boolean | undefined)[] = [];
  const socket = new BunPhysicalSocket(
    fakeRaw({
      send: (_data, compress) => {
        compressed.push(compress);
        return 1;
      },
    }),
  );
  socket.send("a".repeat(8191));
  socket.send("a".repeat(8192));
  socket.send("😀".repeat(2048));
  socket.send(new Uint8Array(16384));
  socket.send(new ArrayBuffer(16384));
  expect(compressed).toEqual([false, true, true, false, false]);
});

/** The bytes of a binary frame, which these tests never send as text. */
function binaryFrame(data: Parameters<RawSocket["send"]>[0]): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new Error("expected a binary frame");
}

function rawSocket(result: () => number) {
  const sent: { data: Parameters<RawSocket["send"]>[0]; compress: boolean | undefined }[] = [];
  let terminated = 0;
  const raw = fakeRaw({
    send: (data, compress) => {
      sent.push({ data, compress });
      return result();
    },
    terminate: () => {
      terminated += 1;
    },
  });
  return { raw, sent, terminated: () => terminated };
}

test("once admitted, compressed text goes out as binary frames the app reads in order", async () => {
  const { raw, sent } = rawSocket(() => 1);
  const socket = new BunPhysicalSocket(raw);
  // Before admission the socket holds no compressor and sends text as it did before.
  socket.send('{"type":"pong"}');
  expect(sent.splice(0)).toEqual([{ data: '{"type":"pong"}', compress: false }]);
  socket.compressText();
  const reader = new TextFrameStreamReader();
  const texts = Array.from({ length: 30 }, (_, n) =>
    JSON.stringify({
      type: "session",
      message: { type: "opencode.event", n, delta: "streamed text" },
    }),
  );
  texts.push("é".repeat(50_000), '{"type":"pong"}');
  for (const text of texts) socket.send(text);
  socket.send(new Uint8Array([0x11, 1, 2]));
  // Every frame is binary and none goes through permessage-deflate.
  expect(sent.every((frame) => typeof frame.data !== "string" && !frame.compress)).toBe(true);
  expect(sent).toHaveLength(texts.length + 1);
  const frames = sent.slice(0, texts.length).map((frame) => binaryFrame(frame.data));
  const decoded: string[] = [];
  for (const frame of frames) decoded.push(await reader.read(frame));
  expect(decoded).toEqual(texts);
  // Each delta compresses against the ones before it.
  expect(frames[20].byteLength).toBeLessThan(Buffer.byteLength(texts[20]) / 4);
  expect([...binaryFrame(sent.at(-1)!.data)]).toEqual([0x11, 1, 2]);
});

test("a compressed frame refers back no further than 16 KiB", () => {
  const { raw, sent } = rawSocket(() => 1);
  const socket = new BunPhysicalSocket(raw);
  socket.compressText();
  // Random text shrinks far only when a frame can refer back to an earlier copy of it.
  const noise = (bytes: number) => randomBytes(bytes).toString("base64");
  const repeated = noise(3_000);
  socket.send(repeated);
  socket.send(repeated);
  socket.send(noise(15_000));
  socket.send(repeated);
  const sizes = sent.map((frame) => binaryFrame(frame.data).byteLength);
  expect(sizes[1]).toBeLessThan(100);
  expect(sizes[3]).toBeGreaterThan(2_500);
});

test("a compressed frame Bun drops terminates the socket", () => {
  let result = 1;
  const { raw, terminated } = rawSocket(() => result);
  const socket = new BunPhysicalSocket(raw);
  socket.compressText();
  expect(socket.send('{"n":1}')).toBe(1);
  result = -1;
  expect(socket.send('{"n":2}')).toBe(-1);
  expect(terminated()).toBe(0);
  result = 0;
  // The client would read every later frame against a window missing this one.
  expect(socket.send('{"n":3}')).toBe(0);
  expect(terminated()).toBe(1);
});

test("a physical error before the encrypted handshake has a consumer does not throw", () => {
  const socket = new BunPhysicalSocket(fakeRaw());
  expect(() => socket.handleError(new Error("handshake interrupted"))).not.toThrow();
});
