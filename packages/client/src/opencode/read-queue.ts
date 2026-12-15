// Queued reads own no slot until started. Removing a queued read must not wait for an
// active read to finish; the caller may have abandoned an entire retained panel.
export class OpenCodeReadQueue {
  private running = 0;
  private readonly pending = new Set<() => void>();

  constructor(
    private readonly concurrency: number,
    private readonly capacity: number,
  ) {}

  run<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.running + this.pending.size >= this.capacity)
      return Promise.reject(new Error("Image read queue is full"));
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        this.pending.delete(start);
        reject(signal.reason);
      };
      const start = () => {
        signal.removeEventListener("abort", cancel);
        this.running++;
        void Promise.resolve()
          .then(() => {
            signal.throwIfAborted();
            return read();
          })
          .then(resolve, reject)
          .finally(() => {
            this.running--;
            const next = this.pending.values().next().value;
            if (next) {
              this.pending.delete(next);
              next();
            }
          });
      };
      if (this.running < this.concurrency) start();
      else {
        this.pending.add(start);
        signal.addEventListener("abort", cancel, { once: true });
      }
    });
  }
}
