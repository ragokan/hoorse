import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managerOutputWriter, MANAGER_LOG_MAX_BYTES } from "./manager-output.js";

test("manager output rotates privately across launches without timestamp-free raw sinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "manager-retention-"));
  const directory = join(root, "manager-logs");
  const file = join(directory, "output.log");
  try {
    let write = managerOutputWriter(root);
    for (let index = 0; index < 12000; index++) {
      if (index === 6000) write = managerOutputWriter(root);
      write({ code: "daemon.manager.output", kind: "lifecycle", index });
    }
    for (const target of [file, `${file}.1`]) {
      const info = await stat(target);
      expect(info.size).toBeLessThanOrEqual(MANAGER_LOG_MAX_BYTES);
      expect(info.mode & 0o777).toBe(0o600);
      const lines = (await readFile(target, "utf8")).trim().split("\n");
      expect(lines.every((line) => Number.isFinite(JSON.parse(line).time))).toBe(true);
    }
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
