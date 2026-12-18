import { readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "@hoorse/protocol/guards";
import { cliIdentity } from "./cli-identity.js";
import { isNotFound } from "../utils/errno.js";

export interface LogFileSettings {
  log?: { file?: { path?: string; rotate?: { maxSize?: string; maxFiles?: number } } };
}

/**
 * The log-file settings in config.json, read without its schema. The daemon opens its log before
 * it validates the whole file, so a config the schema rejects is still logged where it says. A
 * value of the wrong type falls back to the default here. The daemon and the launcher that names
 * its log in a start failure both read the path through this, so they agree on it when the schema
 * rejects the rest of the file.
 */
export function readLogFileSettings(hoorseHome: string): LogFileSettings {
  const configPath = path.join(hoorseHome, "config.json");
  let raw: string;
  try {
    raw = readFileSync(configPath, "utf-8");
  } catch (error) {
    if (isNotFound(error)) return {};
    throw new Error(
      `[Config] Failed to read ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let parsed: unknown;
  try {
    // Editors such as Windows Notepad save UTF-8 with a byte order mark, which JSON.parse rejects.
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(
      `[Config] Invalid JSON in ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const file = asRecord(asRecord(parsed)?.log)?.file;
  const fileRecord = asRecord(file);
  const rotate = asRecord(fileRecord?.rotate);
  const logPath = cliIdentity().channel === "beta" ? undefined : fileRecord?.path;
  const maxSize = rotate?.maxSize;
  const maxFiles = rotate?.maxFiles;
  return {
    log: {
      file: {
        ...(typeof logPath === "string" && logPath ? { path: logPath } : {}),
        rotate: {
          ...(typeof maxSize === "string" && maxSize ? { maxSize } : {}),
          ...(typeof maxFiles === "number" && Number.isInteger(maxFiles) && maxFiles > 0
            ? { maxFiles }
            : {}),
        },
      },
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}
