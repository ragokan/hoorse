import { DH_BYTES, generateNoiseKeyPair, type NoiseKeyPair } from "./noise/index.js";
import type { E2eePrimitives } from "./primitives.js";

export type E2eeKeyPair = NoiseKeyPair;

/** 32 bytes as unpadded base64url. */
const ENCODED_KEY_LENGTH = 43;

export function generateE2eeKeyPair(primitives: E2eePrimitives): E2eeKeyPair {
  return generateNoiseKeyPair(primitives);
}

/** The X25519 public key for a secret key; throws on anything but 32 bytes. */
export function deriveE2eePublicKey(secretKey: Uint8Array, primitives: E2eePrimitives): Uint8Array {
  if (secretKey.byteLength !== DH_BYTES) throw new Error("E2EE secret key must be 32 bytes");
  return primitives.x25519PublicKey(secretKey);
}

/** A daemon's public key as unpadded base64url, the form `server_info.e2eePublicKey` carries. */
export function encodeDaemonPublicKey(key: Uint8Array): string {
  if (key.byteLength !== DH_BYTES) throw new Error("Daemon public key must be 32 bytes");
  return encodeBase64Url(key);
}

/** Reads `encodeDaemonPublicKey` output. Throws on anything but the canonical form of 32 bytes. */
export function decodeDaemonPublicKey(text: string): Uint8Array {
  if (typeof text !== "string" || text.length !== ENCODED_KEY_LENGTH) {
    throw new Error("Daemon public key must be 43 base64url characters");
  }
  const key = decodeBase64Url(text);
  // Unused trailing bits must be zero, so one key has exactly one spelling.
  if (key.byteLength !== DH_BYTES || encodeBase64Url(key) !== text) {
    throw new Error("Daemon public key is not canonical base64url");
  }
  return key;
}

// Buffer's "base64" is on every runtime that runs this file, the app's NSH included; "base64url" is not.
function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeBase64Url(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
}
