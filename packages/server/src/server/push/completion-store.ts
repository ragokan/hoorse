import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import type { Logger } from "../logger.js";
import { ensurePrivateFileAsync } from "../private-files.js";

import { codePointLength } from "@hoorse/protocol/arktype";
import { isNotFound } from "../../utils/errno.js";

export const Identity = type("string > 0").narrow(
  (id, ctx) => codePointLength(id) <= 256 || ctx.mustBe("at most 256 characters"),
);

/** Reads a private JSON file, warning on unreadable content except a missing file. */
export async function loadPrivateJsonFile<T>(
  file: string,
  schema: { assert(value: unknown): T },
  logger: Logger,
  warning: string,
): Promise<T | undefined> {
  try {
    const text = await Bun.file(file).text();
    await ensurePrivateFileAsync(file);
    return schema.assert(JSON.parse(text));
  } catch (error) {
    if (!isNotFound(error)) logger.warn({ err: error }, warning);
    return undefined;
  }
}
