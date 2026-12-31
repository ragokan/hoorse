// Checklist ticks (`trustme.genui.tick`): what people ticked on the checklists agents draw, one file per chat under
// <root>/daemon/ticks. OpenCode has no way to change a stored message's metadata, where the app reads them
// (metadata.trustme.ticks), so the daemon adds them to the message reads it passes on.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type GenuiTickInput, withGenuiTick } from "../../../packages/protocol/src/trustme/genui";
import { isSessionId } from "../../../packages/server/src/opencode/scope";
import { type Json, readJson, record, writeJson } from "../agent-settings-files";
import { AgentError } from "../agents";

export const GENUI_TICKED_EVENT = "trustme.genui.ticked";
/** The most one chat keeps: thousands of ticks. Every read of its messages reads the file. */
const MAX_BYTES = 256 * 1024;
const MESSAGE_READ = /^\/api\/session\/(ses_[A-Za-z0-9]+)\/message(?:\/[^/]+)?$/;

const within = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

export function parseTick(input: unknown): GenuiTickInput | undefined {
  const { sessionId, partId, key, checked } = record(input) ?? {};
  if (!within(sessionId, 256) || !isSessionId(sessionId)) return undefined;
  if (!within(partId, 256) || !within(key, 512) || typeof checked !== "boolean") return undefined;
  return { sessionId, partId, key, checked };
}

export class Ticks {
  constructor(private readonly root: string) {}

  private file(sessionID: string) {
    return join(this.root, "daemon", "ticks", `${sessionID}.json`);
  }

  /** A file that is empty or cut off has no ticks: they must never keep a chat from opening. */
  private read(sessionID: string): Json {
    try {
      return readJson(this.file(sessionID));
    } catch {
      return {};
    }
  }

  save({ sessionId, partId, key, checked }: GenuiTickInput) {
    const saved = this.read(sessionId);
    const next = { ...saved, [partId]: { ...record(saved[partId]), [key]: checked } };
    if (Buffer.byteLength(JSON.stringify(next, null, 2)) >= MAX_BYTES)
      throw new AgentError("This chat has too many ticks to keep another one.");
    writeJson(this.file(sessionId), next);
  }

  forget(sessionID: string) {
    if (isSessionId(sessionID)) rmSync(this.file(sessionID), { force: true });
  }

  /** The chat a call reads messages of, when it has ticks to add; every other call goes to OpenCode untouched. */
  chatRead(call: { method: string; path: string }): string | undefined {
    const sessionID = call.method === "GET" ? MESSAGE_READ.exec(call.path)?.[1] : undefined;
    return sessionID && existsSync(this.file(sessionID)) ? sessionID : undefined;
  }

  /** OpenCode's answer to a message read (`{ data: message | message[] }`) with the chat's ticks. */
  addTo(sessionID: string, body: unknown): unknown {
    const saved = this.read(sessionID);
    const ticked = (message: unknown) => {
      const row = record(message);
      if (!row || !Array.isArray(row.content)) return message;
      let metadata = record(row.metadata);
      for (const part of row.content.map(record)) {
        if (part?.type !== "tool" || typeof part.id !== "string") continue;
        const ticks: Json = record(saved[part.id]) ?? {};
        for (const [key, checked] of Object.entries(ticks))
          metadata = withGenuiTick(metadata, part.id, key, checked === true);
      }
      return metadata === row.metadata ? message : { ...row, metadata };
    };
    const answer = record(body);
    if (!answer) return body;
    return {
      ...answer,
      data: Array.isArray(answer.data) ? answer.data.map(ticked) : ticked(answer.data),
    };
  }
}
