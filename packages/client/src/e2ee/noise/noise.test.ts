// Adapted from Apache-2.0 licensed code; see LICENSE.
import { describe, expect, test } from "bun:test";
import {
  CipherState,
  createNoiseInitiator,
  createNoiseResponder,
  generateNoiseKeyPair,
  NoiseProtocolError,
  NOISE_NK_PROTOCOL_NAME,
} from "./index.js";
import { nobleE2eePrimitives } from "../noble-primitives.js";

describe(NOISE_NK_PROTOCOL_NAME, () => {
  test("stops at the last nonce in both directions and keeps state on a failed tag", () => {
    const MAX = (1n << 64n) - 1n;
    const key = new Uint8Array(32).map((_, i) => i + 1);
    const ad = new Uint8Array(0);
    const sender = new CipherState(nobleE2eePrimitives);
    const receiver = new CipherState(nobleE2eePrimitives);
    sender.initializeKey(key.slice(), MAX - 1n);
    receiver.initializeKey(key.slice(), MAX - 1n);
    const last = sender.encryptWithAd(ad, new Uint8Array([1, 2, 3]));
    expect(sender.nonce()).toBe(MAX);
    expect(() => sender.encryptWithAd(ad, new Uint8Array([4]))).toThrow("nonce exhausted");
    expect(sender.nonce()).toBe(MAX);

    const tampered = last.slice();
    tampered[0] ^= 1;
    expect(() => receiver.decryptWithAd(ad, tampered)).toThrow("authentication failed");
    expect(receiver.nonce()).toBe(MAX - 1n);
    expect(Array.from(receiver.decryptWithAd(ad, last))).toEqual([1, 2, 3]);
    expect(receiver.nonce()).toBe(MAX);
    expect(() => receiver.decryptWithAd(ad, last)).toThrow("nonce exhausted");
  });

  test("refuses to proceed out of turn or after completion", () => {
    const daemon = generateNoiseKeyPair(nobleE2eePrimitives);
    const prologue = new Uint8Array(0);
    const empty = new Uint8Array(0);
    const initiator = createNoiseInitiator({
      primitives: nobleE2eePrimitives,
      remoteStatic: daemon.publicKey,
      prologue,
    });
    const responder = createNoiseResponder({
      primitives: nobleE2eePrimitives,
      localStatic: daemon,
      prologue,
    });
    expect(() => responder.writeMessage(empty)).toThrow(NoiseProtocolError);
    expect(() => initiator.split()).toThrow(NoiseProtocolError);
    responder.readMessage(initiator.writeMessage(empty));
    expect(() => initiator.writeMessage(empty)).toThrow(NoiseProtocolError);
    initiator.readMessage(responder.writeMessage(empty));
    expect(() => initiator.readMessage(empty)).toThrow(NoiseProtocolError);
    initiator.split();
    expect(() => initiator.split()).toThrow(NoiseProtocolError);
  });
});
