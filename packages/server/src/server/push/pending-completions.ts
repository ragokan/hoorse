import "@hoorse/protocol/arktype.config";
import { readFile } from "node:fs/promises";
import { type } from "arktype";
import type pino from "pino";
import { ensurePrivateFileAsync, writePrivateFileAtomicSync } from "../private-files.js";

import { codePointLength } from "@hoorse/protocol/arktype";

const Identity = type("string > 0").narrow(
  (id, ctx) => codePointLength(id) <= 256 || ctx.mustBe("at most 256 characters"),
);
const Record = type({ sessionID: Identity, turn: Identity, createdAt: "number" });
const Records = Record.array().atMostLength(129);
export type PendingCompletion = typeof Record.infer;

/** Identities only. An admitted native event is bound to timestamps on its first reconciled read. */
export class PendingCompletions {
  private records = new Map<string, PendingCompletion>();
  constructor(
    private readonly file: string,
    private readonly logger: pino.Logger,
  ) {}
  async load(): Promise<PendingCompletion[]> {
    try {
      const text = await readFile(this.file, "utf8");
      await ensurePrivateFileAsync(this.file);
      for (const record of Records.assert(JSON.parse(text)))
        this.records.set(record.sessionID, record);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.logger.warn({ err: error }, "Could not load pending completions");
    }
    return [...this.records.values()];
  }
  set(record: PendingCompletion): void {
    if (!Record.allows(record)) return;
    const current = this.records.get(record.sessionID);
    if (current?.turn === record.turn && current.createdAt === record.createdAt) return;
    const next = new Map(this.records);
    next.set(record.sessionID, record);
    if (next.size > 129) next.delete(next.keys().next().value!);
    this.save(next);
  }
  remove(id: string): void {
    if (!this.records.has(id)) return;
    const next = new Map(this.records);
    next.delete(id);
    this.save(next);
  }
  private save(next: Map<string, PendingCompletion>): void {
    writePrivateFileAtomicSync(this.file, JSON.stringify([...next.values()]) + "\n");
    this.records = next;
  }
}
