import type { OpenCodeLogger } from "./connection.js";

/** Bounded reason counts, never upstream error text, URLs, tickets or event/terminal payloads. */
export class TransitionDiagnostics {
  private readonly seen = new Map<string, { at: number; count: number }>();
  constructor(
    private readonly logger?: OpenCodeLogger,
    private readonly now = Date.now,
  ) {}
  record(code: string, fields: Record<string, unknown> = {}) {
    if (!this.logger) return;
    const prior = this.seen.get(code);
    const count = (prior?.count ?? 0) + 1;
    if (prior && this.now() - prior.at < 60000) {
      prior.count = count;
      return;
    }
    (this.logger.info ?? this.logger.debug).call(
      this.logger,
      { code, count, ...fields },
      "OpenCode transport transition",
    );
    if (this.seen.size >= 128) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(code, { at: this.now(), count: 0 });
  }
}
