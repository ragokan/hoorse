import type { Logger } from "./logger.js";

/** Logging policy only. Admission still refuses every unapproved origin, including loopback. */
export class OriginRejections {
  private readonly seen = new Map<string, { at: number; count: number }>();
  constructor(private readonly now = Date.now) {}
  record(logger: Logger, origin: string): void {
    const url = URL.parse(origin);
    const normalized = url && ["http:", "https:"].includes(url.protocol) ? url.origin : "invalid";
    const loopback = !!url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    const prior = this.seen.get(normalized);
    const count = (prior?.count ?? 0) + 1;
    if (prior && this.now() - prior.at < 60000) {
      prior.count = count;
      return;
    }
    logger[loopback ? "debug" : "warn"](
      { origin: normalized, count },
      "Rejected connection from origin",
    );
    if (this.seen.size >= 128) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(normalized, { at: this.now(), count: 0 });
  }
}
