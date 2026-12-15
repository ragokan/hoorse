import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import timings from "../test-utils/ci-timings.json";
import { balanceFiles } from "../test-utils/test-shards";
import { isTest } from "./ci-jobs";
import { removeOwnedTemp } from "./ci-owned-temp";
import { JobRun, privateTemp, SIGNALS } from "./ci-runtime";

const [index = 1, count = 1] = process.argv.slice(2).map(Number);
const tree = join(import.meta.dirname, "..");
const files = [
  ...new Bun.Glob("{src,scripts,test-utils}/**/*.test.ts").scanSync({ cwd: tree }),
].filter(isTest);
const shard = balanceFiles(files, timings, count)[index - 1];
if (!shard) throw new Error(`Expected shard 1..${count}, got ${index}`);

const owned = privateTemp();
const controller = new AbortController();
const stop = () => controller.abort();
for (const signal of SIGNALS) process.on(signal, stop);
let job: JobRun | undefined;
try {
  // Use the invoked Bun, without putting its neighbouring binaries on PATH.
  const bin = join(owned.path, "bin");
  mkdirSync(bin);
  const bun = join(bin, "bun");
  symlinkSync(process.execPath, bun);
  symlinkSync("bun", join(bin, "bunx"));
  job = new JobRun(tree, bun, 1, controller.signal);
  if (Bun.which("claude", { PATH: job.env.PATH }))
    throw new Error("A real provider CLI is on the test PATH");
  if (await job.testedOpenCode()) await job.tests(shard);
  if (controller.signal.aborted) process.exitCode = 130;
  else if (job.failed.length) process.exitCode = 1;
} finally {
  for (const signal of SIGNALS) process.off(signal, stop);
  try {
    job?.close();
  } finally {
    removeOwnedTemp(owned);
  }
}
