import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chacha20 } from "@noble/ciphers/chacha.js";
import { createPrivateKey, createPublicKey, diffieHellman } from "node:crypto";
import {
  CipherState,
  createNoiseInitiator,
  createNoiseResponder,
  generateNoiseKeyPair,
  NoiseEntropyError,
  NoiseProtocolError,
  NOISE_NK_PROTOCOL_NAME,
} from "./noise/index.js";
import vectors from "./noise/fixtures/nk-25519-chachapoly-sha256.json" with { type: "json" };
import { failedE2eeKnownAnswer } from "./known-answers.js";
import { nobleE2eePrimitives } from "./noble-primitives.js";
import type { E2eePrimitives } from "./primitives.js";
import { acceptE2eeHandshake, startE2eeHandshake } from "./channel.js";
import { generateE2eeKeyPair } from "./keys.js";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const fromHex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));

// RFC 8410 headers for a raw X25519 key, the same ones the Android module wraps keys in.
const SPKI_PREFIX = fromHex("302a300506032b656e032100");
const PKCS8_PREFIX = fromHex("302e020100300506032b656e04220420");
const BASE_POINT = new Uint8Array(32).fill(0, 1).fill(9, 0, 1);

/** X25519 through node:crypto, which Bun runs on BoringSSL: a second implementation beside noble. */
function boringX25519(secretKey: Uint8Array, u: Uint8Array): Uint8Array {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, secretKey]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, u]),
    format: "der",
    type: "spki",
  });
  return new Uint8Array(diffieHellman({ privateKey, publicKey }));
}

/** `u` with its top bit cleared, plus 19, little-endian. */
function addNineteen(u: Uint8Array): Uint8Array {
  const out = u.slice();
  out[31] &= 0x7f;
  let carry = 19;
  for (let index = 0; index < 32 && carry > 0; index += 1) {
    const sum = out[index] + carry;
    out[index] = sum & 0xff;
    carry = sum >> 8;
  }
  return out;
}

/** Injected primitives: BoringSSL X25519 and noble ChaCha20-Poly1305, each call counted. */
function injected() {
  const calls = { publicKey: 0, shared: 0, seal: 0, open: 0 };
  const primitives: E2eePrimitives = {
    x25519PublicKey(secretKey) {
      calls.publicKey += 1;
      return boringX25519(secretKey, BASE_POINT);
    },
    x25519SharedSecret(secretKey, publicKey) {
      calls.shared += 1;
      return boringX25519(secretKey, publicKey);
    },
    chacha20Poly1305Seal(key, nonce, associatedData, plaintext) {
      calls.seal += 1;
      return nobleE2eePrimitives.chacha20Poly1305Seal(key, nonce, associatedData, plaintext);
    },
    chacha20Poly1305Open(key, nonce, associatedData, sealed) {
      calls.open += 1;
      return nobleE2eePrimitives.chacha20Poly1305Open(key, nonce, associatedData, sealed);
    },
  };
  return { primitives, calls };
}

describe(`${NOISE_NK_PROTOCOL_NAME} with injected primitives`, () => {
  for (const vector of vectors.vectors) {
    test(`matches vector from ${vector.source}`, () => {
      const { primitives, calls } = injected();
      const keyPair = (secretHex: string) => {
        const secretKey = fromHex(secretHex);
        return { secretKey, publicKey: primitives.x25519PublicKey(secretKey) };
      };
      const responderStatic = keyPair(vector.resp_static);
      expect(hex(responderStatic.publicKey)).toBe(vector.init_remote_static);
      const initiator = createNoiseInitiator({
        remoteStatic: fromHex(vector.init_remote_static),
        prologue: fromHex(vector.init_prologue),
        ephemeral: keyPair(vector.init_ephemeral),
        primitives,
      });
      const responder = createNoiseResponder({
        localStatic: responderStatic,
        prologue: fromHex(vector.resp_prologue),
        ephemeral: keyPair(vector.resp_ephemeral),
        primitives,
      });

      const [m1, m2, ...transport] = vector.messages;
      const msg1 = initiator.writeMessage(fromHex(m1.payload));
      expect(hex(msg1)).toBe(m1.ciphertext);
      expect(hex(responder.readMessage(msg1))).toBe(m1.payload);
      const msg2 = responder.writeMessage(fromHex(m2.payload));
      expect(hex(msg2)).toBe(m2.ciphertext);
      expect(hex(initiator.readMessage(msg2))).toBe(m2.payload);
      if (vector.handshake_hash !== undefined) {
        expect(hex(initiator.handshakeHash())).toBe(vector.handshake_hash);
      }

      const initiatorKeys = initiator.split();
      const responderKeys = responder.split();
      const empty = new Uint8Array(0);
      transport.forEach((message, index) => {
        const fromInitiator = index % 2 === 0;
        const sender = fromInitiator ? initiatorKeys.send : responderKeys.send;
        const receiver = fromInitiator ? responderKeys.receive : initiatorKeys.receive;
        const ciphertext = sender.encryptWithAd(empty, fromHex(message.payload));
        expect(hex(ciphertext)).toBe(message.ciphertext);
        expect(hex(receiver.decryptWithAd(empty, ciphertext))).toBe(message.payload);
      });
      // es and ee on each side, and every AEAD call, went through the injected primitives.
      expect(calls.shared).toBe(4);
      expect(calls.seal).toBe(2 + transport.length);
      expect(calls.open).toBe(2 + transport.length);
    });
  }

  test("a client on injected primitives and a daemon on noble agree", () => {
    const { primitives } = injected();
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const client = startE2eeHandshake(daemon.publicKey, primitives);
    const accepted = acceptE2eeHandshake(daemon, client.message1, nobleE2eePrimitives);
    const channel = client.finish(accepted.message2);
    expect(accepted.channel.open(channel.seal("hello"))).toBe("hello");
    expect(channel.open(accepted.channel.seal("server_info"))).toBe("server_info");
  });

  test("refuses a low-order key whether the primitives throw or return zeros", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    const prologue = new Uint8Array(0);
    const zeroEphemeral = new Uint8Array(32 + 16);
    const throwing = injected().primitives;
    expect(() => boringX25519(daemon.secretKey, new Uint8Array(32))).toThrow();
    const returningZeros: E2eePrimitives = {
      ...nobleE2eePrimitives,
      x25519SharedSecret: () => new Uint8Array(32),
    };
    const returningShort: E2eePrimitives = {
      ...nobleE2eePrimitives,
      x25519SharedSecret: () => new Uint8Array(31).fill(1),
    };
    for (const primitives of [throwing, returningZeros, returningShort]) {
      const responder = createNoiseResponder({ localStatic: daemon, prologue, primitives });
      expect(() => responder.readMessage(zeroEphemeral)).toThrow("invalid DH public key");
    }
  });

  test("a record the primitives cannot authenticate is a protocol error", () => {
    const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
    let refuse = false;
    const refusing: E2eePrimitives = {
      ...nobleE2eePrimitives,
      chacha20Poly1305Open: (key, nonce, associatedData, sealed) => {
        if (refuse) throw new Error("native: tag mismatch");
        return nobleE2eePrimitives.chacha20Poly1305Open(key, nonce, associatedData, sealed);
      },
    };
    const client = startE2eeHandshake(daemon.publicKey, nobleE2eePrimitives);
    const accepted = acceptE2eeHandshake(daemon, client.message1, refusing);
    const channel = client.finish(accepted.message2);
    refuse = true;
    expect(() => accepted.channel.open(channel.seal("hello"))).toThrow(NoiseProtocolError);
  });
});

const EMPTY = new Uint8Array(0);
// Bound, so each noble function can be called on its own.
const x25519PublicKey = nobleE2eePrimitives.x25519PublicKey.bind(nobleE2eePrimitives);
const x25519SharedSecret = nobleE2eePrimitives.x25519SharedSecret.bind(nobleE2eePrimitives);
const chacha20Poly1305Seal = nobleE2eePrimitives.chacha20Poly1305Seal.bind(nobleE2eePrimitives);
const chacha20Poly1305Open = nobleE2eePrimitives.chacha20Poly1305Open.bind(nobleE2eePrimitives);

/** Noble's ChaCha20 keystream without Poly1305: what an open that skips the tag returns. */
function unauthenticated(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array): Uint8Array {
  return chacha20(key, nonce, sealed.subarray(0, sealed.byteLength - 16), undefined, 1);
}

/** A stand-in that breaks the contract on purpose: its results are unknown, so nothing trusts them. */
type WrongFakes = {
  [K in keyof E2eePrimitives]?: E2eePrimitives[K] extends (...args: infer Args) => unknown
    ? (...args: Args) => unknown
    : never;
};

// Each must fail the known answers, so the app keeps noble instead of selecting it.
const refusedProviders: [string, WrongFakes][] = [
  ["a wrong X25519", { x25519SharedSecret: () => new Uint8Array(32).fill(7) }],
  [
    "an X25519 that skips the top-bit mask",
    {
      // Unmasked, the top bit adds 2^255, which is 19 mod 2^255 - 19.
      x25519SharedSecret: (secretKey, publicKey) =>
        x25519SharedSecret(secretKey, publicKey[31] & 0x80 ? addNineteen(publicKey) : publicKey),
    },
  ],
  [
    "a seal that drops the associated data",
    {
      chacha20Poly1305Seal: (key, nonce, _ad, data) =>
        chacha20Poly1305Seal(key, nonce, EMPTY, data),
    },
  ],
  [
    "an open that returns on a bad tag",
    {
      chacha20Poly1305Open: (key, nonce, ad, sealed) => {
        try {
          return chacha20Poly1305Open(key, nonce, ad, sealed);
        } catch {
          return new Uint8Array(0);
        }
      },
    },
  ],
  [
    // The review's probe: through a channel, this opened a forged record as "rerver_info".
    "an open that skips the tag when there is no associated data",
    {
      chacha20Poly1305Open: (key, nonce, ad, sealed) =>
        ad.byteLength === 0
          ? unauthenticated(key, nonce, sealed)
          : chacha20Poly1305Open(key, nonce, ad, sealed),
    },
  ],
  [
    "an open that accepts any tag over an empty plaintext",
    {
      chacha20Poly1305Open: (key, nonce, ad, sealed) =>
        sealed.byteLength === 16 ? new Uint8Array(0) : chacha20Poly1305Open(key, nonce, ad, sealed),
    },
  ],
  [
    "a seal that throws on an empty plaintext",
    {
      chacha20Poly1305Seal: (key, nonce, ad, data) => {
        if (data.byteLength === 0) throw new Error("native: empty input");
        return chacha20Poly1305Seal(key, nonce, ad, data);
      },
    },
  ],
  [
    "a bridge that reads a view's whole buffer",
    {
      chacha20Poly1305Open: (key, nonce, ad, sealed) =>
        chacha20Poly1305Open(key, nonce, ad, new Uint8Array(sealed.buffer, 0, sealed.byteLength)),
    },
  ],
  [
    "a public key that wipes its secret",
    {
      x25519PublicKey: (secretKey) => {
        const publicKey = x25519PublicKey(secretKey);
        secretKey.fill(0);
        return publicKey;
      },
    },
  ],
  [
    "an open that wipes its key",
    {
      chacha20Poly1305Open: (key, nonce, ad, sealed) => {
        const opened = chacha20Poly1305Open(key, nonce, ad, sealed);
        key.fill(0);
        return opened;
      },
    },
  ],
  [
    "a seal that writes over its plaintext",
    {
      chacha20Poly1305Seal: (key, nonce, ad, data) => {
        const sealed = chacha20Poly1305Seal(key, nonce, ad, data);
        data.set(sealed.subarray(0, data.byteLength));
        return sealed;
      },
    },
  ],
  [
    "an X25519 that returns the same buffer every time",
    {
      x25519SharedSecret: (() => {
        const scratch = new Uint8Array(32);
        return (secretKey: Uint8Array, publicKey: Uint8Array) => {
          scratch.set(x25519SharedSecret(secretKey, publicKey));
          return scratch;
        };
      })(),
    },
  ],
  [
    "a seal that returns a plain array",
    {
      chacha20Poly1305Seal: (key, nonce, ad, data) =>
        Array.from(chacha20Poly1305Seal(key, nonce, ad, data)),
    },
  ],
  [
    "a public key one byte too long",
    {
      x25519PublicKey: (secretKey) => {
        const publicKey = new Uint8Array(33);
        publicKey.set(x25519PublicKey(secretKey));
        return publicKey;
      },
    },
  ],
  [
    // The second review's probe: arm64 BoringSSL takes another path above 128 bytes.
    "an open that skips the tag on records over 128 bytes",
    {
      chacha20Poly1305Open: (key, nonce, ad, sealed) =>
        ad.byteLength === 0 && sealed.byteLength - 16 > 128
          ? unauthenticated(key, nonce, sealed)
          : chacha20Poly1305Open(key, nonce, ad, sealed),
    },
  ],
  [
    "a bridge that reads every view from one byte in",
    {
      chacha20Poly1305Open: (key, nonce, ad, sealed) =>
        chacha20Poly1305Open(
          key,
          nonce,
          ad,
          sealed.byteOffset > 0 ? new Uint8Array(sealed.buffer, 1, sealed.byteLength) : sealed,
        ),
    },
  ],
  [
    "an implementation that throws",
    {
      x25519PublicKey: () => {
        throw new Error("native: module missing");
      },
    },
  ],
];

/** The check each stand-in fails: the one aimed at its fault, not an earlier one. */
const expectedFailures: Record<string, string> = {
  "a wrong X25519": "x25519 rfc7748 5.2",
  "an X25519 that skips the top-bit mask": "x25519 rfc7748 5.2",
  "a seal that drops the associated data": "aead rfc8439 seal",
  "an open that returns on a bad tag": "aead rfc8439 tag",
  "an open that skips the tag when there is no associated data": "aead handshake aad",
  "an open that accepts any tag over an empty plaintext": "aead handshake tag",
  "a seal that throws on an empty plaintext": "aead handshake seal",
  "a bridge that reads a view's whole buffer": "aead rfc8439 open",
  "a public key that wipes its secret": "x25519 public key: input changed",
  "an open that wipes its key": "aead rfc8439 open: input changed",
  "a seal that writes over its plaintext": "aead rfc8439 seal: input changed",
  "an X25519 that returns the same buffer every time": "x25519 rfc7748 5.2: answer changed later",
  "a seal that returns a plain array": "aead rfc8439 seal",
  "a public key one byte too long": "x25519 public key",
  "an open that skips the tag on records over 128 bytes": "aead long record tag",
  "a bridge that reads every view from one byte in": "aead record open",
  "an implementation that throws": "x25519 public key",
};

function standIn(name: string): E2eePrimitives {
  const override = refusedProviders.find(([candidate]) => candidate === name)?.[1];
  if (!override) throw new Error(`no stand-in named ${name}`);
  return Object.assign({}, nobleE2eePrimitives, override);
}

/** A channel on `primitives` with no gate in front, and a noble daemon. */
function ungatedChannel(primitives: E2eePrimitives) {
  const daemon = generateE2eeKeyPair(nobleE2eePrimitives);
  const client = startE2eeHandshake(daemon.publicKey, primitives);
  const accepted = acceptE2eeHandshake(daemon, client.message1, nobleE2eePrimitives);
  return { client: client.finish(accepted.message2), daemon: accepted.channel };
}

test("the shared noble primitives can't be swapped out after load", () => {
  expect(Object.isFrozen(nobleE2eePrimitives)).toBe(true);
  const before = { ...nobleE2eePrimitives };
  expect(() => {
    (nobleE2eePrimitives as { x25519PublicKey: unknown }).x25519PublicKey = () =>
      new Uint8Array(32);
  }).toThrow(TypeError);
  expect(nobleE2eePrimitives).toEqual(before);
});

describe("known answers", () => {
  test("noble gives them, twice in one process, and so does BoringSSL's X25519", () => {
    expect(failedE2eeKnownAnswer(nobleE2eePrimitives)).toBeNull();
    expect(failedE2eeKnownAnswer(nobleE2eePrimitives)).toBeNull();
    const { primitives, calls } = injected();
    expect(failedE2eeKnownAnswer(primitives)).toBeNull();
    // The Noise vector and every AEAD shape went through the primitives under test.
    expect(calls).toEqual({ publicKey: 3, shared: 5, seal: 7, open: 17 });
  });

  test.each(refusedProviders)("refuses %s", (name) => {
    // A fixed check name: no exception, key or plaintext text.
    expect(failedE2eeKnownAnswer(standIn(name))).toBe(expectedFailures[name]);
  });

  test("a refused provider leaves the fixtures intact for the next check", () => {
    const wiping = standIn("a public key that wipes its secret");
    expect(failedE2eeKnownAnswer(wiping)).toBe("x25519 public key: input changed");
    expect(failedE2eeKnownAnswer(nobleE2eePrimitives)).toBeNull();
  });

  test("the record checks alone catch an open that skips the tag on records", () => {
    // The review's probe, narrowed so that no handshake-shaped check sees it.
    const skipping: E2eePrimitives = {
      ...nobleE2eePrimitives,
      chacha20Poly1305Open: (key, nonce, ad, sealed) =>
        ad.byteLength === 0 && sealed.byteLength > 16
          ? unauthenticated(key, nonce, sealed)
          : chacha20Poly1305Open(key, nonce, ad, sealed),
    };
    expect(failedE2eeKnownAnswer(skipping)).toBe("aead record tag");
    // Without the gate, a channel on it opens a forged record.
    const { client, daemon } = ungatedChannel(skipping);
    const forged = daemon.seal("server_info");
    forged[forged.length - 1] ^= 1;
    forged[8] ^= 1;
    expect(client.open(forged)).toBe("rerver_info");
  });

  test("the long record catches an open that skips the tag only above 128 bytes", () => {
    const skipping = standIn("an open that skips the tag on records over 128 bytes");
    expect(failedE2eeKnownAnswer(skipping)).toBe("aead long record tag");
    // Without the gate, a channel on it opens a forged 200-byte record; a short one still fails.
    const { client, daemon } = ungatedChannel(skipping);
    const text = "s".repeat(200);
    const forged = daemon.seal(text);
    forged[forged.length - 1] ^= 1;
    forged[8] ^= 1;
    expect(client.open(forged)).toBe("r" + text.slice(1));
    const short = daemon.seal("server_info");
    short[short.length - 1] ^= 1;
    expect(() => client.open(short)).toThrow(NoiseProtocolError);
  });
});

describe("the keyed cipher boundary", () => {
  const key = new Uint8Array(32).fill(3);

  test("refuses an open of the wrong type or length before the counter moves", () => {
    const sender = new CipherState(nobleE2eePrimitives);
    sender.initializeKey(key.slice());
    const sealed = sender.encryptWithAd(EMPTY, new Uint8Array([1, 2, 3]));
    let answer: (opened: Uint8Array) => unknown = (opened) => opened;
    const wrongOpen: WrongFakes = {
      chacha20Poly1305Open: (...args) => answer(chacha20Poly1305Open(...args)),
    };
    const receiver = new CipherState(Object.assign({}, nobleE2eePrimitives, wrongOpen));
    receiver.initializeKey(key.slice());
    for (const wrong of [
      (opened: Uint8Array) => opened.subarray(1),
      (opened: Uint8Array) => Uint8Array.of(...opened, 0),
      (opened: Uint8Array) => Array.from(opened),
    ]) {
      answer = wrong;
      expect(() => receiver.decryptWithAd(EMPTY, sealed)).toThrow("authentication failed");
      expect(receiver.nonce()).toBe(0n);
    }
    answer = (opened) => opened;
    expect(Array.from(receiver.decryptWithAd(EMPTY, sealed))).toEqual([1, 2, 3]);
    expect(receiver.nonce()).toBe(1n);
  });

  test("refuses a seal of the wrong length", () => {
    const sender = new CipherState({
      ...nobleE2eePrimitives,
      chacha20Poly1305Seal: (...args) => chacha20Poly1305Seal(...args).subarray(1),
    });
    sender.initializeKey(key.slice());
    expect(() => sender.encryptWithAd(EMPTY, new Uint8Array([1]))).toThrow(
      "seal returned the wrong length",
    );
  });

  test("a public key of the wrong shape is a protocol error and clears the secret", () => {
    let secret: Uint8Array | null = null;
    const wrongKey: WrongFakes = {
      x25519PublicKey: (secretKey) => {
        secret = secretKey;
        return Array.from(x25519PublicKey(secretKey));
      },
    };
    const primitives: E2eePrimitives = Object.assign({}, nobleE2eePrimitives, wrongKey);
    expect(() => generateNoiseKeyPair(primitives)).toThrow(NoiseProtocolError);
    expect(Array.from(secret!)).toEqual(Array.from({ length: 32 }, () => 0));
  });

  test("only the entropy draw throws NoiseEntropyError", () => {
    const random = spyOn(crypto, "getRandomValues").mockImplementation(() => {
      throw new Error("no entropy");
    });
    try {
      expect(() => generateNoiseKeyPair(nobleE2eePrimitives)).toThrow(NoiseEntropyError);
    } finally {
      random.mockRestore();
    }
    const failing = standIn("an implementation that throws");
    expect(() => generateNoiseKeyPair(failing)).toThrow(NoiseProtocolError);
  });
});

describe("what the iOS and Android bundles import", () => {
  // Metro bundles every module a file imports, used or not. The phone has no JavaScript crypto
  // to fall back to, so noble's X25519 and ChaCha reach it only through noble-primitives.ts,
  // which only web, desktop and the daemon import (`@hoorse/client/e2ee/noble`).
  const sources = [...new Bun.Glob("**/*.ts").scanSync(import.meta.dir)].filter(
    (file) => !file.endsWith(".test.ts") && file !== "noble-primitives.ts",
  );

  test("only noble-primitives.ts imports noble's ciphers and curves", () => {
    expect(sources.length).toBeGreaterThan(8);
    for (const file of sources) {
      const text = readFileSync(`${import.meta.dir}/${file}`, "utf8");
      expect({ file, imports: /@noble\/(ciphers|curves)/.test(text) }).toEqual({
        file,
        imports: false,
      });
    }
  });

  test("the e2ee entry does not export the noble primitives", async () => {
    const entry = await import("./index.js");
    expect(Object.keys(entry)).not.toContain("nobleE2eePrimitives");
    const index = readFileSync(`${import.meta.dir}/index.ts`, "utf8");
    expect(index).not.toContain("noble-primitives");
  });
});
