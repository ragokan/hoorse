import { expect, mock, spyOn, test } from "bun:test";
import * as native from "../runtime/own-service.js";

let observed = Promise.withResolvers<AbortSignal>();
const client = {
  server: {
    async info(options: { signal: AbortSignal }) {
      observed.resolve(options.signal);
      return new Promise<never>((_, reject) => {
        if (options.signal.aborted) reject(options.signal.reason);
        else
          options.signal.addEventListener("abort", () => reject(options.signal.reason), {
            once: true,
          });
      });
    },
  },
};
await mock.module("../runtime/own-service.js", () => ({
  ...native,
  ownService: async () => client,
}));
const { ownService } = await import("./service.js");

test.each(["deadline", "caller"])("own-service probe keeps both bounds: %s", async (source) => {
  observed = Promise.withResolvers<AbortSignal>();
  const deadline = new AbortController();
  const caller = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const error = new DOMException(
    "Probe stopped",
    source === "deadline" ? "TimeoutError" : "AbortError",
  );
  const result = ownService(caller.signal).catch((failure: unknown) => failure);
  try {
    const signal = await observed.promise;
    expect(signal.aborted).toBe(false);
    (source === "deadline" ? deadline : caller).abort(error);
    expect(timeout).toHaveBeenCalledWith(5_000);
    expect(signal.aborted).toBe(true);
    expect(await result).toBe(error);
  } finally {
    caller.abort();
    await result;
    timeout.mockRestore();
  }
});
