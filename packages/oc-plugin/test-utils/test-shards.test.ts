import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { balanceFiles } from "./test-shards";

test("every discovered file runs once in a nonempty, deterministic shard", () => {
  const files = ["slow", "medium", "new", "tiny"];
  const timings = { slow: 100, medium: 80, tiny: 1 };
  const shards = balanceFiles(files, timings, 3);
  expect(shards.every((shard) => shard.length > 0)).toBe(true);
  expect(shards.flat().sort()).toEqual(files.sort());
  expect(shards).toEqual(balanceFiles(files.toReversed(), timings, 3));
});

test("invalid, duplicate and empty shards fail instead of dropping coverage", () => {
  for (const count of [0, -1, 1.5, 3, NaN]) {
    expect(() => balanceFiles(["a", "b"], {}, count)).toThrow();
  }
  expect(() => balanceFiles(["a", "a"], {}, 1)).toThrow();
  expect(() => balanceFiles(["a"], { a: 0 }, 1)).toThrow();
});

test("the measured inventory balances six jobs instead of a 705-second first shard", () => {
  const root = join(import.meta.dirname, "..");
  const files = Array.from(new Bun.Glob("{src,test-utils}/**/*test.ts").scanSync({ cwd: root }));
  const timings = JSON.parse(readFileSync(join(root, "test-utils/ci-timings.json"), "utf8"));
  const shards = balanceFiles(files, timings, 6);
  expect(shards.flat().sort()).toEqual(files.sort());
  const duration = shards.map((shard) =>
    shard.reduce((sum, file) => sum + (timings[file] ?? 10), 0),
  );
  expect(Math.max(...duration) - Math.min(...duration)).toBeLessThan(15);
});
