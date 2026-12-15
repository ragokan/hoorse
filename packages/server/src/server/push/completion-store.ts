import "@hoorse/protocol/arktype.config";
import { readFile } from "node:fs/promises";
import { type } from "arktype";
import type pino from "pino";
import { ensurePrivateFileAsync } from "../private-files.js";

import { codePointLength } from "@hoorse/protocol/arktype";

export const Identity = type("string > 0").narrow(
  (id, ctx) => codePointLength(id) <= 256 || ctx.mustBe("at most 256 characters"),
);

/** Reads a private JSON file, warning on unreadable content except a missing file. */
export async function loadPrivateJsonFile<T>(
  file: string,
  schema: { assert(value: unknown): T },
  logger: pino.Logger,
  warning: string,
): Promise<T | undefined> {
  try {
    const text = await readFile(file, "utf8");
    await ensurePrivateFileAsync(file);
    return schema.assert(JSON.parse(text));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") logger.warn({ err: error }, warning);
    return undefined;
  }
}
