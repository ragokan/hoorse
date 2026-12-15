import "@hoorse/protocol/arktype.config";
import { readFile } from "node:fs/promises";
import { type } from "arktype";
import type pino from "pino";
import { ensurePrivateFileAsync, writePrivateFileAtomicSync } from "../private-files.js";

import { codePointLength } from "@hoorse/protocol/arktype";

const Identity = type("string > 0").narrow(
  (id, ctx) => codePointLength(id) <= 256 || ctx.mustBe("at most 256 characters"),
);
const Turn = type([Identity, "number"]);
const Request = type([Identity, Identity, "number"]);
// Turns stay only while they could still be caught up, never past the catch-up window.
export const MAX_OBSERVED_TURNS = 256;
// Requests stay until answered or cancelled; past this many, the least recently seen pending go.
export const MAX_OBSERVED_REQUESTS = 512;
const Turns = Turn.array().atMostLength(MAX_OBSERVED_TURNS);
const Requests = Request.array().atMostLength(MAX_OBSERVED_REQUESTS);
const State = type({ catchUpFrom: "number", turns: Turns, requests: Requests });
export type ObservedState = typeof State.infer;

/**
 * Where this daemon home's next catch-up starts, the native identities of the turns it observed
 * ending after that point, and of the permission and form requests it observed while they were
 * pending, each with its session and when it was last seen pending. Never a folder: a session can
 * move. Times and identities only, never session content.
 */
export class ObservedCompletions {
  constructor(
    private readonly file: string,
    private readonly logger: pino.Logger,
  ) {}
  async load(): Promise<ObservedState | undefined> {
    try {
      const text = await readFile(this.file, "utf8");
      await ensurePrivateFileAsync(this.file);
      return State.assert(JSON.parse(text));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logger.warn({ err: error }, "Could not load observed completions");
      return undefined;
    }
  }
  save(state: ObservedState): void {
    try {
      writePrivateFileAtomicSync(this.file, JSON.stringify(state) + "\n");
    } catch (error) {
      this.logger.warn({ err: error }, "Could not save observed completions");
    }
  }
}
