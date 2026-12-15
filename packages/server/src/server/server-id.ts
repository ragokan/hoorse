import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

import type { LoggerLike } from "./persisted-config.js";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "./private-files.js";

const SERVER_ID_FILENAME = "server-id";

function getLogger(logger: LoggerLike | undefined): LoggerLike | undefined {
  return logger?.child({ module: "server-id" });
}

function getServerIdPath(hoorseHome: string): string {
  return path.join(hoorseHome, SERVER_ID_FILENAME);
}

function generateServerId(): string {
  // 9 bytes -> 12 base64url chars; keep it short + URL-safe.
  const rand = randomBytes(9).toString("base64url");
  return `srv_${rand}`;
}

/**
 * Stable daemon identifier scoped to a given $HOORSE_HOME.
 *
 * - Persisted to `$HOORSE_HOME/server-id`
 * - Can be overridden via `HOORSE_SERVER_ID` (useful for tests)
 */
export function getOrCreateServerId(
  hoorseHome: string,
  options?: { env?: NodeJS.ProcessEnv; logger?: LoggerLike },
): string {
  const env = options?.env ?? process.env;
  const log = getLogger(options?.logger);
  const serverIdPath = getServerIdPath(hoorseHome);

  const envOverride =
    typeof env.HOORSE_SERVER_ID === "string" && env.HOORSE_SERVER_ID.trim().length > 0
      ? env.HOORSE_SERVER_ID.trim()
      : null;

  if (envOverride) {
    // Persist the override for consistent identity across restarts.
    if (!existsSync(serverIdPath)) {
      try {
        writePrivateFileAtomicSync(serverIdPath, `${envOverride}\n`);
        log?.info({ serverId: envOverride }, "Persisted HOORSE_SERVER_ID override");
      } catch (error) {
        log?.warn?.({ error }, "Failed to persist HOORSE_SERVER_ID override");
      }
    } else {
      ensurePrivateFile(serverIdPath);
    }
    return envOverride;
  }

  if (existsSync(serverIdPath)) {
    try {
      ensurePrivateFile(serverIdPath);
      const raw = readFileSync(serverIdPath, "utf8");
      const parsed = raw.trim();
      if (parsed.length > 0) {
        return parsed;
      }
    } catch (error) {
      log?.warn?.({ error }, "Failed to read server-id file, regenerating");
    }
  }

  const created = generateServerId();
  try {
    writePrivateFileAtomicSync(serverIdPath, `${created}\n`);
  } catch (error) {
    log?.warn?.({ error }, "Failed to persist serverId (continuing with in-memory id)");
  }
  return created;
}
