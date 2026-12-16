import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import type { Logger } from "../logger.js";
import { writePrivateFileAtomicSync } from "../private-files.js";
import { Identity, loadPrivateJsonFile } from "./completion-store.js";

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
    private readonly logger: Logger,
  ) {}
  async load(): Promise<ObservedState | undefined> {
    return loadPrivateJsonFile(
      this.file,
      State,
      this.logger,
      "Could not load observed completions",
    );
  }
  save(state: ObservedState): void {
    try {
      writePrivateFileAtomicSync(this.file, JSON.stringify(state) + "\n");
    } catch (error) {
      this.logger.warn({ err: error }, "Could not save observed completions");
    }
  }
}
