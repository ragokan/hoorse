import { expect, test } from "bun:test";
import { darwinStatfsAbi, memoryFromVmStatistics } from "./darwin.js";

test("computes Memory Used independently of the wired and compressed breakdown", () => {
  const pageSize = 16_384;
  const vm = Buffer.alloc(152);
  vm.writeUInt32LE(226, 0); // free, including speculative
  vm.writeUInt32LE(169, 12); // wired
  vm.writeUInt32LE(15, 88); // purgeable
  vm.writeUInt32LE(7, 92); // speculative
  vm.writeUInt32LE(106, 128); // compressor
  vm.writeUInt32LE(248, 136); // external (file-backed)
  vm.writeUInt32LE(750, 140); // internal (anonymous)
  expect(memoryFromVmStatistics(vm, pageSize, 1536 * pageSize)).toEqual({
    total: 1536 * pageSize,
    used: 1069 * pageSize,
    wired: 169 * pageSize,
    compressed: 106 * pageSize,
  });
});

// Matches the SDK’s struct statfs with 64-bit inodes on each target.
test.each([
  ["arm64", "statfs"],
  ["x64", "statfs$INODE64"],
] as const)("uses the modern statfs layout on %s", (arch, symbol) => {
  expect(darwinStatfsAbi(arch)).toEqual({ symbol, blockSize: 0, blocks: 8, freeBlocks: 16 });
});
