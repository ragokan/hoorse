import { describe, expect, test } from "bun:test";
import { createLimit } from "./limit.js";

describe("createLimit", () => {
  test("runs a serial limit in call order", async () => {
    const limit = createLimit(1);
    const events: string[] = [];
    let release!: () => void;
    const first = limit(async () => {
      events.push("first start");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      events.push("first end");
      return 1;
    });
    const second = limit(async () => {
      events.push("second start");
      return 2;
    });
    const third = limit(async () => {
      events.push("third start");
      return 3;
    });
    await Bun.sleep(0);
    expect(events).toEqual(["first start"]);
    release();
    expect(await Promise.all([first, second, third])).toEqual([1, 2, 3]);
    expect(events).toEqual(["first start", "first end", "second start", "third start"]);
  });

  test("caps concurrency and starts queued work as slots free", async () => {
    const limit = createLimit(2);
    let active = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const task = (value: number) =>
      limit(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => gates.push(resolve));
        active -= 1;
        return value;
      });
    const first = task(1);
    const second = task(2);
    const third = task(3);
    expect(active).toBe(2);
    expect(peak).toBe(2);
    gates.shift()!();
    await Bun.sleep(0);
    expect(active).toBe(2);
    while (gates.length > 0) gates.shift()!();
    expect(await Promise.all([first, second, third])).toEqual([1, 2, 3]);
    expect(peak).toBe(2);
  });

  test("releases the slot when a task throws synchronously or rejects", async () => {
    const limit = createLimit(1);
    await expect(
      limit(() => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    await expect(limit(() => Promise.reject(new Error("async")))).rejects.toThrow("async");
    expect(await limit(async () => 4)).toBe(4);
  });

  test("rejects non-positive and non-integer concurrency", () => {
    expect(() => createLimit(0)).toThrow(RangeError);
    expect(() => createLimit(1.5)).toThrow(RangeError);
  });
});
