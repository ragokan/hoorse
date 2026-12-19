import { describe, expect, test } from "bun:test";
import {
  acceptE2eeHandshake,
  decodeDaemonPublicKey,
  E2EE_HANDSHAKE_MESSAGE_BYTES,
  encodeDaemonPublicKey,
  generateE2eeKeyPair,
  maxSealedPlaintextBytes,
  NoiseProtocolError,
  sealedByteLength,
  startE2eeHandshake,
} from "./index.js";
import { CipherState, createNoiseInitiator } from "./noise/index.js";
import { MAX_CHUNK_DATA_BYTES } from "./protected-records.js";
import { nobleE2eePrimitives } from "./noble-primitives.js";

function connect() {
  const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
  const client = startE2eeHandshake(daemon.publicKey, nobleE2eePrimitives);
  const accepted = acceptE2eeHandshake(daemon, client.message1, nobleE2eePrimitives);
  return {
    daemon,
    message1: client.message1,
    message2: accepted.message2,
    client: client.finish(accepted.message2),
    server: accepted.channel,
  };
}

function bytesOf(length: number): Uint8Array {
  return new Uint8Array(length).map((_, i) => (i * 31 + 7) & 0xff);
}

describe("encrypted route channel", () => {
  test("both handshake messages are 48 bytes and the keys line up", () => {
    const { message1, message2, client, server } = connect();
    expect(message1.byteLength).toBe(E2EE_HANDSHAKE_MESSAGE_BYTES);
    expect(message2.byteLength).toBe(E2EE_HANDSHAKE_MESSAGE_BYTES);
    expect(server.open(client.seal("hello"))).toBe("hello");
    expect(client.open(server.seal("server_info"))).toBe("server_info");
  });

  // The 10 MiB row seals and opens 60 MiB in the pure-JS cipher: about a second alone and well past
  // Bun's default 5 s on a gate with several workers. The work is real, so the rows get room.
  test.each([
    0,
    1,
    MAX_CHUNK_DATA_BYTES - 1,
    MAX_CHUNK_DATA_BYTES,
    MAX_CHUNK_DATA_BYTES + 1,
    65_535,
    65_536,
    10 * 1024 * 1024,
  ])(
    "round-trips a %i-byte binary frame and the same text frame, keeping each kind",
    (length) => {
      const { client, server } = connect();
      const bytes = bytesOf(length);
      const record = client.seal(bytes);
      expect(record.byteLength).toBe(sealedByteLength(length));
      const binary = server.open(record);
      if (!(binary instanceof ArrayBuffer)) throw new Error("expected a binary frame");
      expect(binary).toBeInstanceOf(ArrayBuffer);
      expect(Buffer.from(binary).equals(Buffer.from(bytes))).toBe(true);

      const text = "é".repeat(Math.floor(length / 2)) + (length % 2 ? "x" : "");
      const opened = client.open(server.seal(text));
      expect(typeof opened).toBe("string");
      expect(opened).toBe(text);
      // An ArrayBuffer frame seals like its bytes.
      const reopened = server.open(client.seal(bytes.slice().buffer));
      if (!(reopened instanceof ArrayBuffer)) throw new Error("expected a binary frame");
      expect(Buffer.from(reopened).length).toBe(length);
    },
    60_000,
  );

  test("a daemon holding another key refuses message 1", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const other = generateE2eeKeyPair(nobleE2eePrimitives);
    const client = startE2eeHandshake(other.publicKey, nobleE2eePrimitives);
    expect(() => acceptE2eeHandshake(daemon, client.message1, nobleE2eePrimitives)).toThrow(
      NoiseProtocolError,
    );
  });

  test("a client refuses a message 2 the pinned key did not produce", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const client = startE2eeHandshake(daemon.publicKey, nobleE2eePrimitives);
    // Someone on the path answers with their own ephemeral and a guessed tag.
    expect(() => client.finish(bytesOf(E2EE_HANDSHAKE_MESSAGE_BYTES))).toThrow(NoiseProtocolError);
    const truncated = startE2eeHandshake(daemon.publicKey, nobleE2eePrimitives);
    const { message2 } = acceptE2eeHandshake(daemon, truncated.message1, nobleE2eePrimitives);
    expect(() => truncated.finish(message2.subarray(0, 47))).toThrow(NoiseProtocolError);
  });

  test("the prologue binds the construction: upstream's relay prologue does not complete", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const relay = createNoiseInitiator({
      primitives: nobleE2eePrimitives,
      remoteStatic: daemon.publicKey,
      prologue: new TextEncoder().encode("hoorse-relay-e2ee/1"),
    });
    expect(() =>
      acceptE2eeHandshake(daemon, relay.writeMessage(new Uint8Array(0)), nobleE2eePrimitives),
    ).toThrow(NoiseProtocolError);
  });

  test("rejects message 1 with a payload or the wrong length", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const initiator = createNoiseInitiator({
      primitives: nobleE2eePrimitives,
      remoteStatic: daemon.publicKey,
      prologue: new TextEncoder().encode("hoorse-e2ee/1"),
    });
    expect(() =>
      acceptE2eeHandshake(daemon, initiator.writeMessage(new Uint8Array([1])), nobleE2eePrimitives),
    ).toThrow("handshake message has the wrong length");
    expect(() => acceptE2eeHandshake(daemon, new Uint8Array(0), nobleE2eePrimitives)).toThrow(
      NoiseProtocolError,
    );
  });

  test("a replayed message 1 gets fresh daemon keys, so its recorded records fail", () => {
    const { daemon, message1, client } = connect();
    const recorded = client.seal("hello with a password");
    const replay = acceptE2eeHandshake(daemon, message1, nobleE2eePrimitives);
    expect(() => replay.channel.open(recorded)).toThrow(NoiseProtocolError);
  });

  test("rejects duplicate, reordered, reflected, truncated and oversized-header records", () => {
    const duplicate = connect();
    const once = duplicate.client.seal("one");
    expect(duplicate.server.open(once)).toBe("one");
    expect(() => duplicate.server.open(once)).toThrow(NoiseProtocolError);

    const reorder = connect();
    reorder.client.seal("first");
    const second = reorder.client.seal("second");
    expect(() => reorder.server.open(second)).toThrow(NoiseProtocolError);

    const reflect = connect();
    expect(() => reflect.client.open(reflect.client.seal("mine"))).toThrow(NoiseProtocolError);

    const truncate = connect();
    const whole = truncate.client.seal(bytesOf(MAX_CHUNK_DATA_BYTES + 10));
    expect(() => truncate.server.open(whole.subarray(0, whole.byteLength - 1))).toThrow(
      NoiseProtocolError,
    );

    const oversized = connect();
    const record = oversized.client.seal(bytesOf(4));
    // The length prefix claims more ciphertext than the record carries.
    const forged = record.slice();
    forged[0] = 0xff;
    forged[1] = 0xff;
    expect(() => oversized.server.open(forged)).toThrow(NoiseProtocolError);
  });

  test("a cleared cipher state refuses instead of passing data through", () => {
    const state = new CipherState(nobleE2eePrimitives);
    state.initializeKey(new Uint8Array(32).fill(1));
    state.clear();
    expect(state.hasKey()).toBe(false);
    expect(() => state.encryptWithAd(new Uint8Array(0), new Uint8Array([1]))).toThrow(
      "cipher state cleared",
    );
    expect(() => state.decryptWithAd(new Uint8Array(0), new Uint8Array(17))).toThrow(
      "cipher state cleared",
    );
  });

  test("a closed channel clears its keys and refuses both directions", () => {
    const { client, server } = connect();
    const record = client.seal("late");
    server.close();
    expect(() => server.open(record)).toThrow("channel closed");
    expect(() => server.seal("late")).toThrow("channel closed");
  });

  test("sizes a sealed frame against a wire limit", () => {
    const limit = 100 * 1024 * 1024;
    const max = maxSealedPlaintextBytes(limit);
    expect(sealedByteLength(max)).toBeLessThanOrEqual(limit);
    expect(sealedByteLength(max + 1)).toBeGreaterThan(limit);
    expect(maxSealedPlaintextBytes(24)).toBe(0);
    expect(maxSealedPlaintextBytes(23)).toBe(-1);
  });
});

describe("daemon public key text", () => {
  test("round-trips 32 bytes as 43 base64url characters", () => {
    const { publicKey } = generateE2eeKeyPair(nobleE2eePrimitives);
    const text = encodeDaemonPublicKey(publicKey);
    expect(text).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(decodeDaemonPublicKey(text)).toEqual(publicKey);
    expect(encodeDaemonPublicKey(new Uint8Array(32).fill(0xff))).toBe(
      Buffer.from(new Uint8Array(32).fill(0xff)).toString("base64url"),
    );
  });

  test("refuses anything but the canonical form of 32 bytes", () => {
    const text = encodeDaemonPublicKey(generateE2eeKeyPair(nobleE2eePrimitives).publicKey);
    const last = text.at(-1)!;
    // The final character carries two unused bits; flipping one gives the same bytes.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const sibling = alphabet[alphabet.indexOf(last) ^ 1];
    for (const bad of [
      "",
      text.slice(0, 42),
      `${text}A`,
      `${text}=`,
      text.replace(/.$/, "+"),
      text.slice(0, 42) + sibling,
    ]) {
      expect(() => decodeDaemonPublicKey(bad)).toThrow();
    }
    expect(() => encodeDaemonPublicKey(new Uint8Array(31))).toThrow("32 bytes");
  });

  test("a character outside the alphabet is reported as not canonical", () => {
    const text = encodeDaemonPublicKey(generateE2eeKeyPair(nobleE2eePrimitives).publicKey);
    for (const bad of [text.replace(/.$/, "+"), text.replace(/.$/, "!"), text.replace(/^./, "/")])
      expect(() => decodeDaemonPublicKey(bad)).toThrow(
        "Daemon public key is not canonical base64url",
      );
  });
});
