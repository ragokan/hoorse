import { expect, test } from "bun:test";
import { ttlMemo } from "./ttl-memo";

test("keeps an answer until its time is up, then loads again", async () => {
  let time = 0;
  let loads = 0;
  const remember = ttlMemo(100, 8, () => time);
  const load = async () => ++loads;
  expect(await remember("a", load)).toBe(1);
  time = 99;
  expect(await remember("a", load)).toBe(1);
  expect(await remember("b", load)).toBe(2);
  time = 100;
  expect(await remember("a", load)).toBe(3);
  expect(loads).toBe(3);
});

test("callers that arrive during a load share it, however long it takes", async () => {
  let time = 0;
  let loads = 0;
  const gate = Promise.withResolvers<string>();
  const remember = ttlMemo(10, 8, () => time);
  const load = () => {
    loads++;
    return gate.promise;
  };
  const first = remember("a", load);
  time = 1_000;
  const second = remember("a", load);
  gate.resolve("done");
  expect(await Promise.all([first, second])).toEqual(["done", "done"]);
  expect(loads).toBe(1);
});

test("a failed load is not kept, a synchronous throw included", async () => {
  const remember = ttlMemo(1_000);
  let loads = 0;
  await expect(
    remember("a", async () => {
      loads++;
      throw new Error("first");
    }),
  ).rejects.toThrow("first");
  await expect(
    remember("a", () => {
      loads++;
      throw new Error("second");
    }),
  ).rejects.toThrow("second");
  expect(await remember("a", async () => ++loads)).toBe(3);
  expect(await remember("a", async () => ++loads)).toBe(3);
});

test("forgets the oldest entry past its limit", async () => {
  const remember = ttlMemo(1_000, 2);
  let loads = 0;
  const load = async () => ++loads;
  await remember("a", load);
  await remember("b", load);
  await remember("c", load);
  expect(loads).toBe(3);
  await remember("b", load);
  await remember("c", load);
  expect(loads).toBe(3);
  await remember("a", load);
  expect(loads).toBe(4);
});
