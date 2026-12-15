import "@hoorse/protocol/arktype.config";
import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import type { Logger } from "pino";
import { type } from "arktype";
import {
  decodeDaemonPublicKey,
  deriveE2eePublicKey,
  encodeDaemonPublicKey,
  generateE2eeKeyPair,
  type E2eeKeyPair,
} from "@hoorse/client/e2ee";
import { nobleE2eePrimitives } from "@hoorse/client/e2ee/noble";
import { createPrivateFileExclusive, ensurePrivateFileAsync } from "./private-files.js";

export const E2EE_KEY_FILENAME = "e2ee-key.json";

const E2eeKeyFileSchema = type({
  "+": "reject",
  version: "1",
  secretKey: "string",
  publicKey: "string",
});

/** The key file names its path relative to the home in errors; the home can carry a user name. */
export class E2eeKeyFileError extends Error {
  constructor(message: string) {
    super(`${E2EE_KEY_FILENAME}: ${message}`);
    this.name = "E2eeKeyFileError";
  }
}

/**
 * The daemon's X25519 key for encrypted routes, `$HOORSE_HOME/e2ee-key.json` (mode 0600). The
 * first start creates it; a key that exists is never replaced, because apps pin its public half.
 */
export async function loadOrCreateE2eeKey(
  hoorseHome: string,
  logger?: Pick<Logger, "warn">,
): Promise<E2eeKeyPair> {
  const filePath = path.join(hoorseHome, E2EE_KEY_FILENAME);
  const existing = await readE2eeKey(filePath, logger);
  if (existing) return existing;
  const created = generateE2eeKeyPair(nobleE2eePrimitives);
  const text = `${JSON.stringify({
    version: 1,
    secretKey: encodeDaemonPublicKey(created.secretKey),
    publicKey: encodeDaemonPublicKey(created.publicKey),
  })}\n`;
  if (await createPrivateFileExclusive(filePath, text)) return created;
  // Another start created it between the read and the write.
  const raced = await readE2eeKey(filePath, logger);
  if (!raced) throw new E2eeKeyFileError("disappeared while it was created");
  return raced;
}

async function readE2eeKey(
  filePath: string,
  logger: Pick<Logger, "warn"> | undefined,
): Promise<E2eeKeyPair | null> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new E2eeKeyFileError(`unreadable (${(error as NodeJS.ErrnoException).code ?? "error"})`);
  }
  const { mode } = await stat(filePath);
  await ensurePrivateFileAsync(filePath);
  if ((mode & 0o077) !== 0) {
    // Tightening now does not take back a key someone already read.
    logger?.warn(
      { file: E2EE_KEY_FILENAME, previousMode: (mode & 0o777).toString(8).padStart(4, "0") },
      "Restricted the daemon key file to 0600; it was open to other users. If they could have read it, delete it and add encrypted backups again",
    );
  }
  let parsed: typeof E2eeKeyFileSchema.infer;
  try {
    parsed = E2eeKeyFileSchema.assert(JSON.parse(text));
  } catch {
    throw new E2eeKeyFileError("not a version 1 key file");
  }
  let secretKey: Uint8Array;
  let publicKey: Uint8Array;
  try {
    // Both halves use the public key's text form: 32 bytes of unpadded base64url.
    secretKey = decodeDaemonPublicKey(parsed.secretKey);
    publicKey = decodeDaemonPublicKey(parsed.publicKey);
  } catch {
    throw new E2eeKeyFileError("keys are not 32-byte base64url values");
  }
  if (
    encodeDaemonPublicKey(deriveE2eePublicKey(secretKey, nobleE2eePrimitives)) !== parsed.publicKey
  ) {
    throw new E2eeKeyFileError("public key does not match the secret key");
  }
  return { secretKey, publicKey };
}
