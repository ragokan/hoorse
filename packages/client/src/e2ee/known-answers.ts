import { sha256 } from "@noble/hashes/sha2.js";
import { createNoiseInitiator } from "./noise/index.js";
import type { E2eePrimitives } from "./primitives.js";

/**
 * The first known answer `primitives` gets wrong, by a fixed check name, or null when it gives
 * them all. The app runs it once before using its native module: an implementation that computes
 * something else would fail every handshake as if the daemon's key had changed, or worse, accept a
 * forged record. The names carry no input, output or exception text.
 *
 * Besides the RFC 7748 and RFC 8439 answers it covers the shapes the channel uses: a handshake
 * payload (empty plaintext, 32-byte transcript hash as associated data), a short record and a
 * 600-byte one (framed plaintext, no associated data, opened from where a record's first and
 * second chunks start), each with its tampered forms, and the initiator's side of one Noise NK
 * vector. The long record matters because arm64 BoringSSL takes another code path above 128
 * bytes, which is where most records go. Each call gets fresh inputs that must come back
 * unchanged, every bad input is built from the fixture rather than from what the implementation
 * returned, and every answer is read again at the end, so an implementation that writes to its
 * inputs or reuses an output buffer fails.
 *
 * The record and handshake answers were computed with OpenSSL 3.5.9 (Node 22.23.4); the tests check
 * noble, BoringSSL X25519, OpenSSL, the JDK and CryptoKit against them.
 */
export function failedE2eeKnownAnswer(primitives: E2eePrimitives): string | null {
  const checks = new KnownAnswers(primitives);
  try {
    checks.x25519();
    checks.rfc8439();
    checks.handshakePayload();
    checks.record();
    checks.longRecord();
    checks.noiseVector();
    checks.answersUnchanged();
  } catch (error) {
    return error instanceof CheckFailed ? error.check : "unexpected failure";
  }
  return null;
}

class CheckFailed extends Error {
  constructor(readonly check: string) {
    super(check);
  }
}

const TAG_BYTES = 16;

const RFC7748 = {
  scalar: "4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d",
  // The top bit of this u-coordinate is set: the receiver must mask it.
  u: "e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493",
  out: "95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957",
  alice: "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
  alicePublic: "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
  bob: "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb",
  bobPublic: "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f",
  shared: "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742",
};

const RFC8439 = {
  key: "808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f",
  nonce: "070000004041424344454647",
  aad: "50515253c0c1c2c3c4c5c6c7",
  // "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future,
  // sunscreen would be it."
  plaintext:
    "4c616469657320616e642047656e746c656d656e206f662074686520636c617373206f66202739393a204966204920" +
    "636f756c64206f6666657220796f75206f6e6c79206f6e652074697020666f7220746865206675747572652c207375" +
    "6e73637265656e20776f756c642062652069742e",
  sealed:
    "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92" +
    "728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b" +
    "4831d7bc3ff4def08e4b7a9de576d26586cec64b6116" +
    "1ae10b594f09e26a7e902ecbd0600691",
};

/** A handshake payload: the tag over an empty plaintext, with the transcript hash as AAD. */
const HANDSHAKE = {
  key: "2d5c6f10798aa41638ff808e478d63763c85e19cb50a567a2b1aaccd25e1cf26",
  nonce: "000000000000000000000000",
  aad: "49e8516b6294e2c5cc45521dbcd261239e7a16d49e6da71393ace502a3efefbb",
  tag: "2f850c07b0710947a548947f0bf3355d",
};

/** A record: `server_info` framed as one text chunk, under nonce 1 and no AAD. */
const RECORD = {
  key: "e94e67bc9024ad8d496af368235045271a2607d25f52f2115045b7da071869c1",
  nonce: "000000000100000000000000",
  plaintext: "00030000000b7365727665725f696e666f",
  sealed: "1df6eab2ca8635aa68abfd62a0ad7c0cc11f613fbc562aacc38af0be3ef2b375cc",
};

/**
 * A record past arm64 BoringSSL's 128-byte path: 594 pattern bytes framed as one binary chunk,
 * under nonce 2 and no AAD. Compared by SHA-256 to keep the fixture small.
 */
const LONG_RECORD = {
  key: RECORD.key,
  nonce: "000000000200000000000000",
  plaintext: "010300000252" + patternHex(594),
  plaintextSha256: "2d7ec8f3104684c6f5a2df9426a0ff8fbf8fbb464232207cff58aa7293823f12",
  sealedSha256: "a31c9790424bb85e6a7df054d2ed158f5fe8636ec08a65044d01f48abad14dd9",
};

/** Where a record's first chunk starts (after its length prefix), and its second. */
const FIRST_CHUNK_OFFSET = 2;
const SECOND_CHUNK_OFFSET = 2 + 65_535 + 2;

/** noise-c's basic NK vector (noise/fixtures), through its handshake and two transport messages. */
const NOISE = {
  prologue: "50726f6c6f677565313233",
  initiatorEphemeral: "893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a",
  responderStaticPublic: "31e0303fd6418d2f8c0e78b91f22e8caed0fbe48656dcf4767e4834f701b8f62",
  handshakeHash: "d5c4ce9ffe8bcd940aa50f842a5d4d90d3f7163f4b3916deb87a5d747712d718",
  messages: [
    {
      payload: "4c756477696720766f6e204d69736573",
      ciphertext:
        "ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79448134d00711fdb390a0d178fa00" +
        "8f6d47f49a76e297aa164052a3d842aa8ff7d8",
    },
    {
      payload: "4d757272617920526f746862617264",
      ciphertext:
        "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f1448088438ea16e3701bc0d77744f117bee" +
        "22451628b075da65d4114bd343e2d93006c4",
    },
    {
      payload: "462e20412e20486179656b",
      ciphertext: "a62de29ce27cb80245d440d986ed816c156e9d757d7008df2198b0",
    },
    {
      payload: "4361726c204d656e676572",
      ciphertext: "174a35f11c689f4530d7208618e0564ae12f2f50ba8eb4df5382ff",
    },
  ],
};

class KnownAnswers {
  private readonly answers: {
    bytes: Uint8Array;
    expected: string;
    digest: boolean;
    check: string;
  }[] = [];

  constructor(private readonly primitives: E2eePrimitives) {}

  x25519(): void {
    const p = this.primitives;
    this.answer("x25519 rfc7748 5.2", RFC7748.out, [RFC7748.scalar, RFC7748.u], ([scalar, u]) =>
      p.x25519SharedSecret(scalar!, u!),
    );
    this.answer("x25519 public key", RFC7748.alicePublic, [RFC7748.alice], ([secret]) =>
      p.x25519PublicKey(secret!),
    );
    this.answer("x25519 public key", RFC7748.bobPublic, [RFC7748.bob], ([secret]) =>
      p.x25519PublicKey(secret!),
    );
    this.answer(
      "x25519 rfc7748 6.1",
      RFC7748.shared,
      [RFC7748.alice, RFC7748.bobPublic],
      ([a, b]) => p.x25519SharedSecret(a!, b!),
    );
    // u = 0 has order 1: an implementation throws or gives zeros, which the handshake refuses.
    this.refusal(
      "x25519 low order",
      [RFC7748.alice, "00".repeat(32)],
      ([a, u]) => p.x25519SharedSecret(a!, u!),
      { zerosAllowed: true },
    );
  }

  rfc8439(): void {
    const { key, nonce, aad, plaintext, sealed } = RFC8439;
    this.seal("aead rfc8439", key, nonce, aad, plaintext, sealed);
    this.open("aead rfc8439", key, nonce, aad, sealed, plaintext, 1);
    this.refuseOpen("aead rfc8439 tag", key, nonce, aad, flip(sealed, sealed.length / 2 - 1), 1);
  }

  handshakePayload(): void {
    const { key, nonce, aad, tag } = HANDSHAKE;
    this.seal("aead handshake", key, nonce, aad, "", tag);
    this.open("aead handshake", key, nonce, aad, tag, "", 1);
    this.refuseOpen("aead handshake tag", key, nonce, aad, flip(tag, 0), 1);
    this.refuseOpen("aead handshake tag", key, nonce, aad, flip(tag, TAG_BYTES - 1), 1);
    this.refuseOpen("aead handshake aad", key, nonce, flip(aad, 31), tag, 1);
    // Dropping the AAD from a tag-only open must not authenticate either.
    this.refuseOpen("aead handshake aad", key, nonce, "", tag, 1);
  }

  record(): void {
    const { key, nonce, plaintext, sealed } = RECORD;
    const tagStart = sealed.length / 2 - TAG_BYTES;
    const at = FIRST_CHUNK_OFFSET;
    this.seal("aead record", key, nonce, "", plaintext, sealed);
    // Sealing again under the same key and nonce gives the same answer and leaves the first alone.
    this.seal("aead record", key, nonce, "", plaintext, sealed);
    this.open("aead record", key, nonce, "", sealed, plaintext, at);
    this.refuseOpen("aead record tag", key, nonce, "", flip(sealed, tagStart), at);
    this.refuseOpen("aead record tag", key, nonce, "", flip(sealed, sealed.length / 2 - 1), at);
    this.refuseOpen("aead record ciphertext", key, nonce, "", flip(sealed, 8), at);
    this.refuseOpen("aead record aad", key, nonce, "00", sealed, at);
  }

  longRecord(): void {
    const { key, nonce, plaintext, plaintextSha256, sealedSha256 } = LONG_RECORD;
    const at = SECOND_CHUNK_OFFSET;
    const sealedBytes = this.answer(
      "aead long record seal",
      sealedSha256,
      [key, nonce, "", plaintext],
      ([k, n, a, text]) => this.primitives.chacha20Poly1305Seal(k!, n!, a!, text!),
      { digest: true },
    );
    // Its SHA-256 matched the fixture's, so these are the fixture's bytes, copied before any other
    // call runs.
    const sealed = toHex(sealedBytes);
    this.answer(
      "aead long record open",
      plaintextSha256,
      [key, nonce, "", sealed],
      ([k, n, a, s]) => this.primitives.chacha20Poly1305Open(k!, n!, a!, s!),
      { digest: true, viewOffset: at },
    );
    this.refuseOpen(
      "aead long record tag",
      key,
      nonce,
      "",
      flip(sealed, sealed.length / 2 - 1),
      at,
    );
    this.refuseOpen("aead long record ciphertext", key, nonce, "", flip(sealed, 300), at);
  }

  /**
   * The app only ever runs the initiator, so the vector runs that side: message 1 must match, the
   * vector's message 2 must read, and both transport messages must match. The tests run both roles
   * through injected primitives. The responder side would double the cost of the check, most of it
   * the SHA-256 that stays in JavaScript.
   */
  noiseVector(): void {
    const check = "noise nk vector";
    try {
      const secretKey = fromHex(NOISE.initiatorEphemeral);
      const publicKey = this.primitives.x25519PublicKey(secretKey);
      const initiator = createNoiseInitiator({
        remoteStatic: fromHex(NOISE.responderStaticPublic),
        prologue: fromHex(NOISE.prologue),
        ephemeral: { secretKey, publicKey },
        primitives: this.primitives,
      });
      const [m1, m2, m3, m4] = NOISE.messages;
      const handshake =
        toHex(initiator.writeMessage(fromHex(m1!.payload))) === m1!.ciphertext &&
        toHex(initiator.readMessage(fromHex(m2!.ciphertext))) === m2!.payload &&
        toHex(initiator.handshakeHash()) === NOISE.handshakeHash;
      if (!handshake) throw new CheckFailed(check);
      const keys = initiator.split();
      const empty = new Uint8Array(0);
      const transport =
        toHex(keys.send.encryptWithAd(empty, fromHex(m3!.payload))) === m3!.ciphertext &&
        toHex(keys.receive.decryptWithAd(empty, fromHex(m4!.ciphertext))) === m4!.payload;
      if (!transport) throw new CheckFailed(check);
    } catch (error) {
      throw error instanceof CheckFailed ? error : new CheckFailed(check);
    }
  }

  /** An implementation that reuses an output buffer has overwritten an earlier answer by now. */
  answersUnchanged(): void {
    for (const { bytes, expected, digest, check } of this.answers) {
      if (answerOf(bytes, digest) !== expected)
        throw new CheckFailed(`${check}: answer changed later`);
    }
  }

  private seal(
    check: string,
    key: string,
    nonce: string,
    aad: string,
    plaintext: string,
    sealed: string,
  ): void {
    this.answer(`${check} seal`, sealed, [key, nonce, aad, plaintext], ([k, n, a, text]) =>
      this.primitives.chacha20Poly1305Seal(k!, n!, a!, text!),
    );
  }

  /** Opens from a view `offset` bytes into a larger buffer, as records arrive. */
  private open(
    check: string,
    key: string,
    nonce: string,
    aad: string,
    sealed: string,
    plaintext: string,
    offset: number,
  ): void {
    this.answer(
      `${check} open`,
      plaintext,
      [key, nonce, aad, sealed],
      ([k, n, a, s]) => this.primitives.chacha20Poly1305Open(k!, n!, a!, s!),
      { viewOffset: offset },
    );
  }

  private refuseOpen(
    check: string,
    key: string,
    nonce: string,
    aad: string,
    sealed: string,
    offset: number,
  ): void {
    this.refusal(
      check,
      [key, nonce, aad, sealed],
      ([k, n, a, s]) => this.primitives.chacha20Poly1305Open(k!, n!, a!, s!),
      { viewOffset: offset },
    );
  }

  /** Checks one call's result against `expected` (hex, or its SHA-256 with `digest`) and returns it. */
  private answer(
    check: string,
    expected: string,
    inputs: string[],
    call: (bytes: Uint8Array[]) => unknown,
    options: { viewOffset?: number; digest?: boolean } = {},
  ): Uint8Array {
    const digest = options.digest === true;
    const bytes = makeInputs(inputs, options.viewOffset ?? 0);
    let result: unknown;
    try {
      result = call(bytes);
    } catch {
      throw new CheckFailed(check);
    }
    if (!(result instanceof Uint8Array) || answerOf(result, digest) !== expected) {
      throw new CheckFailed(check);
    }
    requireUnchanged(check, bytes, inputs);
    this.answers.push({ bytes: result, expected, digest, check });
    return result;
  }

  private refusal(
    check: string,
    inputs: string[],
    call: (bytes: Uint8Array[]) => unknown,
    options: { viewOffset?: number; zerosAllowed?: boolean } = {},
  ): void {
    const bytes = makeInputs(inputs, options.viewOffset ?? 0);
    let refused = false;
    try {
      const result = call(bytes);
      refused =
        options.zerosAllowed === true &&
        result instanceof Uint8Array &&
        result.length === 32 &&
        result.every((byte) => byte === 0);
    } catch {
      refused = true;
    }
    if (!refused) throw new CheckFailed(check);
    requireUnchanged(check, bytes, inputs);
  }
}

function answerOf(bytes: Uint8Array, digest: boolean): string {
  return toHex(digest ? sha256(bytes) : bytes);
}

/** Fresh arrays for one call; with an offset, the last one is a view that far into a larger buffer. */
function makeInputs(inputs: string[], viewOffset: number): Uint8Array[] {
  return inputs.map((hex, index) => {
    const bytes = fromHex(hex);
    if (viewOffset === 0 || index !== inputs.length - 1) return bytes;
    const buffer = new Uint8Array(viewOffset + bytes.length + 1).fill(0xa5);
    buffer.set(bytes, viewOffset);
    return buffer.subarray(viewOffset, viewOffset + bytes.length);
  });
}

function requireUnchanged(check: string, bytes: Uint8Array[], inputs: string[]): void {
  if (bytes.some((input, index) => toHex(input) !== inputs[index])) {
    throw new CheckFailed(`${check}: input changed`);
  }
}

/** `length` bytes of the pattern `(i * 31 + 7) & 0xff`, as hex. */
function patternHex(length: number): string {
  let hex = "";
  for (let index = 0; index < length; index += 1) {
    hex += ((index * 31 + 7) & 0xff).toString(16).padStart(2, "0");
  }
  return hex;
}

/** `hex` with the low bit of byte `index` flipped. */
function flip(hex: string, index: number): string {
  const bytes = fromHex(hex);
  bytes[index]! ^= 1;
  return toHex(bytes);
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
