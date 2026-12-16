import { expect, spyOn, test } from "bun:test";
import { CompletionDelivery } from "./completion-delivery.js";

test("invalidations with no pending completion do no drain work", async () => {
  const delivery = new CompletionDelivery({
    attempt: async () => "done",
    log() {},
  });
  const clear = spyOn(globalThis, "clearTimeout");
  let calls = 0;
  try {
    for (let n = 0; n < 1_000; n++)
      delivery.observe({ type: "rpc.opencode-improved.edges.changed", data: {} });
  } finally {
    calls = clear.mock.calls.length;
    clear.mockRestore();
  }
  expect(calls).toBe(0);
  await delivery.close();
});
