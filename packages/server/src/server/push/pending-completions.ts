import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import type { Logger } from "../logger.js";
import { writePrivateFileAtomicSync } from "../private-files.js";
import { Identity, loadPrivateJsonFile } from "./completion-store.js";

const Record = type({ sessionID: Identity, turn: Identity, createdAt: "number" });
const Records = Record.array().atMostLength(129);
export type PendingCompletion = typeof Record.infer;

/** Identities only. An admitted native event is bound to timestamps on its first reconciled read. */
export class PendingCompletions {
  private records = new Map<string, PendingCompletion>();
  constructor(
    private readonly file: string,
    private readonly logger: Logger,
  ) {}
  async load(): Promise<PendingCompletion[]> {
    const loaded = await loadPrivateJsonFile(
      this.file,
      Records,
      this.logger,
      "Could not load pending completions",
    );
    for (const record of loaded ?? []) this.records.set(record.sessionID, record);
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
