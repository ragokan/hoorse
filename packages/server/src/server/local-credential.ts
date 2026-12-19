import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  normalizeLoopbackToLocalhost,
  parseConnectionUri,
} from "@hoorse/protocol/daemon-endpoints";

import {
  DAEMON_PID_FILE,
  LOCAL_CREDENTIAL_FILE,
  isLocalDaemonCredential,
} from "@hoorse/protocol/local-daemon";
import { field } from "@hoorse/protocol/guards";
import { writePrivateFileAtomic } from "./private-files.js";
import { isNotFound } from "../utils/errno.js";

export async function writeLocalCredential(home: string): Promise<string> {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  await writePrivateFileAtomic(join(home, LOCAL_CREDENTIAL_FILE), `${token}\n`);
  return token;
}

export async function deleteLocalCredential(home: string): Promise<void> {
  await unlink(join(home, LOCAL_CREDENTIAL_FILE)).catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
  });
}

function readLocalCredential(home: string): string | null {
  try {
    const token = readFileSync(join(home, LOCAL_CREDENTIAL_FILE), "utf8").trim();
    return isLocalDaemonCredential(token) ? token : null;
  } catch {
    return null;
  }
}

export function matchesLocalCredential(expected: string, candidate: string): boolean {
  const actual = Buffer.from(candidate);
  const reference = Buffer.from(expected);
  return actual.length === reference.length && timingSafeEqual(actual, reference);
}

function normalizeTarget(target: string): string | null {
  try {
    const trimmed = target.trim();
    if (trimmed.startsWith("tcp://")) {
      const parsed = parseConnectionUri(trimmed);
      const endpoint = parsed.isIpv6
        ? `[${parsed.host}]:${parsed.port}`
        : `${parsed.host}:${parsed.port}`;
      return normalizeLoopbackToLocalhost(endpoint);
    }
    if (trimmed.startsWith("unix://")) return trimmed;
    if (trimmed.startsWith("/")) return `unix://${trimmed}`;
    if (/^\d+$/.test(trimmed)) return `localhost:${trimmed}`;
    return normalizeLoopbackToLocalhost(trimmed);
  } catch {
    return null;
  }
}

export function readLocalCredentialForTarget(home: string, target: string): string | null {
  try {
    const listen = field(JSON.parse(readFileSync(join(home, DAEMON_PID_FILE), "utf8")), "listen");
    if (typeof listen !== "string") return null;
    const selected = normalizeTarget(target);
    const listening = normalizeTarget(listen);
    if (!selected || !listening || selected !== listening) return null;
    return readLocalCredential(home);
  } catch {
    return null;
  }
}
