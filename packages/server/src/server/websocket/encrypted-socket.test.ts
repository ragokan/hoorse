import { expect, test } from "bun:test";
import { createLogger } from "../logger.js";
import {
  E2EE_DAEMON_HANDSHAKE_CLOSE_CODE,
  E2EE_DAEMON_RECORD_CLOSE_CODE,
  E2EE_HANDSHAKE_FAILED,
  E2EE_RECORD_REJECTED,
  generateE2eeKeyPair,
  sealedByteLength,
  startE2eeHandshake,
  type E2eeChannel,
} from "@hoorse/client/e2ee";
import { nobleE2eePrimitives } from "@hoorse/client/e2ee/noble";
import {
  acceptEncryptedSocket,
  type EncryptablePhysicalSocket,
  type EncryptedSocket,
} from "./encrypted-socket.js";

const logger = createLogger({ level: "silent" });

class FakePhysicalSocket implements EncryptablePhysicalSocket {
  onMessage: (data: string | Buffer) => void = () => undefined;
  onClose: (code: number, reason: string) => void = () => undefined;
  onError: (error: unknown) => void = () => undefined;
  closed = new Promise<void>(() => undefined);
  readyState = 1;
  sendResult = 100;
  sent: Uint8Array[] = [];
  closes: Array<{ code?: number; reason?: string }> = [];
  terminated = 0;
  send(data: string | Uint8Array | ArrayBuffer): number {
    if (typeof data === "string") throw new Error("plaintext on an encrypted socket");
    this.sent.push(data instanceof Uint8Array ? data.slice() : new Uint8Array(data));
    return this.sendResult;
  }
  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
    this.readyState = 3;
  }
  terminate(): void {
    this.terminated += 1;
    this.readyState = 3;
  }
  waitForDrain(): Promise<void> {
    return Promise.resolve();
  }
  /** Bun delivers a binary frame as a Buffer and a text frame as a string. */
  receive(data: Uint8Array | string): void {
    this.onMessage(typeof data === "string" ? data : Buffer.from(data));
  }
}

function accept(options: { maxRecordBytes?: number; timeoutMs?: number } = {}) {
  const keyPair = generateE2eeKeyPair(nobleE2eePrimitives);
  const physical = new FakePhysicalSocket();
  const opened: EncryptedSocket[] = [];
  acceptEncryptedSocket(physical, {
    keyPair,
    logger,
    timeoutMs: options.timeoutMs ?? 60_000,
    maxRecordBytes: () => options.maxRecordBytes ?? Number.POSITIVE_INFINITY,
    onOpen: (socket) => opened.push(socket),
  });
  return { keyPair, physical, opened };
}

function connect(options: { maxRecordBytes?: number } = {}) {
  const daemon = accept(options);
  const client = startE2eeHandshake(daemon.keyPair.publicKey, nobleE2eePrimitives);
  daemon.physical.receive(client.message1);
  const channel: E2eeChannel = client.finish(daemon.physical.sent[0]);
  const socket = daemon.opened[0];
  const received: unknown[] = [];
  socket.onMessage = (data) => received.push(data);
  return { ...daemon, channel, socket, received };
}

test("hands over an encrypted socket whose frames read like Bun's", () => {
  const { physical, channel, socket, received } = connect();
  expect(physical.sent[0].byteLength).toBe(48);
  physical.receive(channel.seal('{"type":"hello"}'));
  physical.receive(channel.seal(new Uint8Array([1, 2, 3])));
  expect(received[0]).toBe('{"type":"hello"}');
  const binary = received[1];
  expect(Buffer.isBuffer(binary)).toBe(true);
  if (!Buffer.isBuffer(binary)) throw new Error("expected a binary frame");
  expect([...binary]).toEqual([1, 2, 3]);

  expect(socket.send('{"type":"session"}')).toBe(100);
  socket.send(new Uint8Array([9, 8]));
  expect(channel.open(physical.sent[1])).toBe('{"type":"session"}');
  const opened = channel.open(physical.sent[2]);
  if (typeof opened === "string") throw new Error("expected a binary frame");
  expect(new Uint8Array(opened)).toEqual(new Uint8Array([9, 8]));
  expect(physical.closes).toEqual([]);
});

test("a handshake for another key closes with the key failure the client reports", () => {
  const { physical, opened } = accept();
  physical.receive(
    startE2eeHandshake(generateE2eeKeyPair(nobleE2eePrimitives).publicKey, nobleE2eePrimitives)
      .message1,
  );
  expect(opened).toEqual([]);
  expect(physical.sent).toEqual([]);
  expect(physical.closes).toEqual([
    { code: E2EE_DAEMON_HANDSHAKE_CLOSE_CODE, reason: E2EE_HANDSHAKE_FAILED },
  ]);
});

test("a plaintext hello on /ws/e2ee fails the handshake", () => {
  const { physical, opened } = accept();
  physical.receive('{"type":"hello","clientId":"c","protocolVersion":2}');
  expect(opened).toEqual([]);
  expect(physical.closes[0]?.reason).toBe(E2EE_HANDSHAKE_FAILED);
});

test("a socket that never sends message 1 is closed at the deadline", async () => {
  const { physical, opened } = accept({ timeoutMs: 20 });
  await Bun.sleep(60);
  expect(opened).toEqual([]);
  expect(physical.closes).toEqual([{ code: 4001, reason: "Handshake timeout" }]);
});

test("replayed, reordered, reflected and plaintext records close with 1011 and deliver nothing", () => {
  const cases: Array<(context: ReturnType<typeof connect>) => void> = [
    ({ physical, channel }) => {
      const record = channel.seal("one");
      physical.receive(record);
      physical.receive(record);
    },
    ({ physical, channel }) => {
      const first = channel.seal("one");
      const second = channel.seal("two");
      physical.receive(second);
      physical.receive(first);
    },
    ({ physical, socket }) => {
      socket.send("mine");
      physical.receive(physical.sent.at(-1)!);
    },
    ({ physical }) => physical.receive('{"type":"ping"}'),
  ];
  for (const attack of cases) {
    const context = connect();
    attack(context);
    expect(context.received.filter((frame) => frame !== "one")).toEqual([]);
    expect(context.physical.closes).toEqual([
      { code: E2EE_DAEMON_RECORD_CLOSE_CODE, reason: E2EE_RECORD_REJECTED },
    ]);
    expect(() => context.socket.send("after")).not.toThrow();
    expect(context.socket.send("after")).toBe(0);
  }
});

test("an oversized record closes with 1009 before it is decrypted", () => {
  const limit = sealedByteLength(64 * 1024);
  const { physical, channel, received } = connect({ maxRecordBytes: limit });
  physical.receive(channel.seal(new Uint8Array(64 * 1024 + 1)));
  expect(received).toEqual([]);
  expect(physical.closes).toEqual([{ code: 1009, reason: "Message too big" }]);
});

test("a record Bun dropped terminates the socket, because the nonce sequence has a gap", () => {
  const { physical, socket } = connect();
  physical.sendResult = 0;
  expect(socket.send("lost")).toBe(0);
  expect(physical.terminated).toBe(1);
});

test("close and error events pass through", () => {
  const { physical, socket } = connect();
  const events: unknown[] = [];
  socket.onClose = (code, reason) => events.push(["close", code, reason]);
  socket.onError = (error) =>
    events.push(["error", error instanceof Error ? error.message : undefined]);
  physical.onError(new Error("boom"));
  physical.onClose(1006, "");
  expect(socket.closed).toBe(physical.closed);
  expect(events).toEqual([
    ["error", "boom"],
    ["close", 1006, ""],
  ]);
});
