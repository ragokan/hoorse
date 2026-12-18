import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../logger.js";
import { expect, test } from "bun:test";
import { ObservedCompletions } from "./observed-completions.js";
import { PendingCompletions } from "./pending-completions.js";
import { removeAfter } from "../../../../../test-utils/remove-after.js";

function captureLogger() {
  const lines: Array<{ level: number; msg: string }> = [];
  const logger = createLogger(
    { level: "debug" },
    { write: (line: string) => lines.push(JSON.parse(line)) },
  );
  return { logger, lines };
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "completion-store-"));
  using _removal = removeAfter(dir);
  await run(dir);
}

test("missing and corrupt completion files load as empty and warn only on corrupt", async () => {
  await withTempDir(async (dir) => {
    const missing = captureLogger();
    const pendingMissing = new PendingCompletions(
      join(dir, "missing-pending.json"),
      missing.logger,
    );
    const observedMissing = new ObservedCompletions(
      join(dir, "missing-observed.json"),
      missing.logger,
    );
    expect(await pendingMissing.load()).toEqual([]);
    expect(await observedMissing.load()).toBeUndefined();
    expect(missing.lines).toEqual([]);

    const corruptFile = join(dir, "corrupt.json");
    writeFileSync(corruptFile, "{not json");
    const corrupt = captureLogger();
    const pendingCorrupt = new PendingCompletions(corruptFile, corrupt.logger);
    const observedCorrupt = new ObservedCompletions(corruptFile, corrupt.logger);
    expect(await pendingCorrupt.load()).toEqual([]);
    expect(await observedCorrupt.load()).toBeUndefined();
    expect(corrupt.lines.filter((line) => line.level === 40).map((line) => line.msg)).toEqual([
      "Could not load pending completions",
      "Could not load observed completions",
    ]);
  });
});

test("pending saves stay fatal while observed saves warn", async () => {
  await withTempDir(async (dir) => {
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "file");
    const captured = captureLogger();
    const pending = new PendingCompletions(join(blocker, "pending.json"), captured.logger);
    expect(() => pending.set({ sessionID: "sess", turn: "turn", createdAt: 1 })).toThrow();
    const observed = new ObservedCompletions(join(blocker, "observed.json"), captured.logger);
    expect(() => observed.save({ catchUpFrom: 0, turns: [], requests: [] })).not.toThrow();
    expect(captured.lines.map((line) => line.msg)).toContain("Could not save observed completions");
  });
});

test("pending records round-trip through the private completion file", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "pending.json");
    const logger = captureLogger().logger;
    const first = new PendingCompletions(file, logger);
    first.set({ sessionID: "sess", turn: "turn", createdAt: 7 });
    const second = new PendingCompletions(file, logger);
    expect(await second.load()).toEqual([{ sessionID: "sess", turn: "turn", createdAt: 7 }]);
  });
});
