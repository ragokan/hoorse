import { expect, mock, test } from "bun:test";

process.env.BUN_CONFIG_MAX_HTTP_REQUESTS = "2";
const sessions = new Map<string, unknown>();
class Missing extends Error {
  readonly _tag = "SessionNotFoundError";
}
const client = {
  session: {
    async get({ sessionID }: { sessionID: string }) {
      if (!sessions.has(sessionID)) throw new Missing();
      return sessions.get(sessionID);
    },
    async context() {
      return [];
    },
    inbox: {
      async list() {
        return [];
      },
    },
    async interrupt() {},
    async update() {},
  },
  event: {
    async *subscribe({ signal }: { signal: AbortSignal }) {
      yield { type: "server.connected", data: {} };
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  },
};
await mock.module("./service.js", () => ({
  ownService: async () => client,
  meetsMinimum: () => true,
}));
const { admitNative } = await import("./local.js");

test("a failed admission releases its only permit for the next caller", async () => {
  await expect(
    admitNative(async () => {
      throw new Error("admission failed");
    }),
  ).rejects.toThrow("admission failed");
  const admitted = await admitNative(async () => "next");
  expect(await admitted.execution).toBe("next");
}, 10_000);
