import { expect, test } from "bun:test";
import { mapBounded } from "./bounded.js";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("results keep input order and no more than the limit run at once", async () => {
  let active = 0;
  let peak = 0;
  const items = Array.from({ length: 50 }, (_, index) => index);
  const results = await mapBounded(items, 8, async (item) => {
    peak = Math.max(peak, ++active);
    await tick();
    active--;
    return item * 2;
  });
  expect(results).toEqual(items.map((item) => item * 2));
  expect(peak).toBe(8);
});

test("a failure stops new work, joins what is in flight and throws the first error", async () => {
  const started: number[] = [];
  const finished: number[] = [];
  const failure = new Error("first");
  await expect(
    mapBounded([0, 1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      started.push(item);
      await tick();
      if (item === 1) throw failure;
      await tick();
      finished.push(item);
      return item;
    }),
  ).rejects.toBe(failure);
  // Nothing is left running behind the rejection, and later items never started.
  expect([...started].sort((a, b) => a - b)).toEqual([0, 1, 2]);
  expect([...finished].sort((a, b) => a - b)).toEqual([0, 2]);
});

test("an aborted signal stops the pool before the next item", async () => {
  const abort = new AbortController();
  const seen: number[] = [];
  await expect(
    mapBounded(
      [0, 1, 2, 3],
      1,
      async (item) => {
        seen.push(item);
        abort.abort(new Error("cancelled"));
        await tick();
        return item;
      },
      abort.signal,
    ),
  ).rejects.toThrow("cancelled");
  expect(seen).toEqual([0]);
});

test("failure selection sees every started worker's error, even after abort", async () => {
  const abort = new AbortController();
  const failure = new Error("native transport failed");
  const started: number[] = [];
  await expect(
    mapBounded(
      [0, 1, 2],
      2,
      async (item) => {
        started.push(item);
        await tick();
        if (item === 0) {
          abort.abort();
          abort.signal.throwIfAborted();
        }
        throw failure;
      },
      abort.signal,
      (errors) => {
        expect(errors).toEqual([abort.signal.reason, failure]);
        return failure;
      },
    ),
  ).rejects.toBe(failure);
  expect(started).toEqual([0, 1]);
});

test("an empty input resolves at once and a limit below one still runs the work", async () => {
  expect(await mapBounded([], 4, async () => 1)).toEqual([]);
  expect(await mapBounded([1, 2], 0, async (item) => item)).toEqual([1, 2]);
});
