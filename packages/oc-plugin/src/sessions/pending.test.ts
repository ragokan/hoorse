import { expect, mock, test } from "bun:test";

// The first read of a lane holds it until released; later reads answer at once.
const held = Promise.withResolvers<void>();
let permissionReads = 0;
await mock.module("../runtime/own-service", () => ({
  NativeTransportError: class extends Error {},
  ownService: async () => ({
    debug: { location: { list: async () => [{ directory: "/work" }] } },
    permission: {
      request: {
        async list(_input: unknown, options: { signal?: AbortSignal }) {
          if (permissionReads++ === 0) {
            await held.promise;
            options.signal?.throwIfAborted();
          }
          return { data: [] };
        },
      },
    },
    form: { list: async () => ({ data: [] }) },
  }),
}));
const { createPendingInputsRpc } = await import("./pending");

test("a caller that gives up while its lane is busy leaves the queue at once", async () => {
  const { handlers } = createPendingInputsRpc();
  const input = { sessions: [{ id: "ses_1", location: { directory: "/work" } }] };
  const error = () => {
    throw new Error("No declared error");
  };
  const first = handlers["sessions.pending.list"](input, {
    signal: new AbortController().signal,
    error,
  });
  await Bun.sleep(10);
  const caller = new AbortController();
  const second = handlers["sessions.pending.list"](input, { signal: caller.signal, error });
  const settled = second.then(
    () => "answered",
    () => "rejected",
  );
  await Bun.sleep(10);
  caller.abort();
  const outcome = await Promise.race([settled, Bun.sleep(200).then(() => "still waiting")]);
  held.resolve();
  await first;
  expect(outcome).toBe("rejected");
  // The abandoned call never read for nobody.
  expect(permissionReads).toBe(1);
});
