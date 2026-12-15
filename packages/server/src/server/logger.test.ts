import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "bun:test";
import { resolveDaemonVersion } from "./daemon-version.js";
import { createRootLogger, resolveLogConfig } from "./logger.js";
import { captureDiagnosticRecords, nativeDiagnostic } from "./diagnostic-records.js";
import { DaemonProblemStore } from "./problem-log/store.js";

const repoRoot = path.resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const loggerModuleUrl = new URL("./logger.ts", import.meta.url).href;

async function runLoggerFixture(source: string): Promise<{ stdout: string; stderr: string }> {
  const tempDir = await mkdtemp(path.join(tmpdir(), "hoorse-logger-fixture-"));
  const runnerPath = path.join(tempDir, "runner.mjs");
  await writeFile(
    runnerPath,
    `
      import { createRootLogger } from ${JSON.stringify(loggerModuleUrl)};

      ${source}
    `,
  );

  const child = spawn("node", ["--import", "tsx", runnerPath], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });

  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });

  expect(code, stderr).toBe(0);
  return { stdout, stderr };
}

describe("resolveLogConfig", () => {
  it("defaults to stdout JSON", () => {
    const result = resolveLogConfig(undefined);

    expect(result).toEqual({
      console: {
        level: "info",
      },
    });
  });
});

describe("createRootLogger", () => {
  it.each(["error", "fatal"] as const)(
    "retains warnings and errors independently of an %s console",
    async (level) => {
      const home = await mkdtemp(path.join(tmpdir(), "hoorse-logger-retention-"));
      const problemLog = new DaemonProblemStore({ hoorseHome: home });
      const lines: string[] = [];
      try {
        const logger = createRootLogger(
          { log: { console: { level } } },
          {
            problemLog,
            destination: {
              write(line) {
                lines.push(line);
              },
            },
          },
        ).child({ module: "retention-regression" });
        logger.info("not retained");
        logger.warn("retained warning");
        logger.error("retained error");
        logger.fatal("retained fatal");
        expect(lines.map((line) => JSON.parse(line).msg)).toEqual(
          level === "error" ? ["retained error", "retained fatal"] : ["retained fatal"],
        );
        expect(
          problemLog
            .list()
            .daemon.entries.map((entry) => entry.message)
            .sort(),
        ).toEqual(["retained error", "retained fatal", "retained warning"]);
      } finally {
        problemLog.close();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it("includes the daemon version in child logger entries", async () => {
    const { stdout } = await runLoggerFixture(`
      const logger = createRootLogger(undefined);
      logger.child({ name: "fixture" }).info("versioned child logger");
      logger.flush();
    `);

    expect(JSON.parse(stdout)).toMatchObject({
      pid: expect.any(Number),
      hostname: expect.any(String),
      daemonVersion: resolveDaemonVersion(),
      name: "fixture",
      msg: "versioned child logger",
    });
  });

  it("writes to stdout even when log.file is configured: the daemon hands it its log stream", async () => {
    const hoorseHome = await mkdtemp(path.join(tmpdir(), "hoorse-logger-no-worker-file-"));
    const logPath = path.join(hoorseHome, "daemon.log");

    const { stdout } = await runLoggerFixture(`
      const logger = createRootLogger({ log: { file: { path: ${JSON.stringify(logPath)} } } });
      logger.info({ proof: "stdout-only" }, "default destination");
      logger.flush();
    `);

    expect(stdout).toContain('"proof":"stdout-only"');
    expect(stdout).toContain('"msg":"default destination"');
    expect(existsSync(logPath)).toBe(false);
  });
});

describe("captureDiagnosticRecords", () => {
  const SENTINEL = "SENTINEL-native-text-must-not-persist";
  const VALID = { code: "opencode.stderr", kind: "log_record", nativeLevel: "error" };
  const OMITTED = { code: "opencode.stderr.omitted", reason: "oversized", count: 1 };

  function capture(budget = 64 * 1024) {
    const written: Record<string, unknown>[] = [];
    const records = captureDiagnosticRecords({
      code: "opencode.stderr",
      secrets: [],
      budget,
      describe: nativeDiagnostic,
      write: (fields) => written.push(fields),
    });
    return { written, ...records };
  }

  it("keeps a classifiable record that follows a split oversized line", () => {
    const { written, push, end } = capture();
    push(SENTINEL.padEnd(5000, "x"));
    push(`${SENTINEL}-tail\n`);
    push(`ERROR ${SENTINEL}-valid-after\n`);
    push("\n");
    end();
    expect(written).toEqual([OMITTED, VALID]);
    expect(JSON.stringify(written)).not.toContain("SENTINEL");
  });

  it("keeps a classifiable record that follows a record-size overflow", () => {
    const { written, push, end } = capture();
    push(`Error: ${SENTINEL}\n`);
    for (let index = 0; index < 3; index += 1) push(`${SENTINEL.padEnd(3999, "y")}\n`);
    push(`ERROR ${SENTINEL}-valid-after\n`);
    push("\n");
    end();
    expect(written).toEqual([OMITTED, VALID]);
    expect(JSON.stringify(written)).not.toContain("SENTINEL");
  });

  it("omits the whole record when an unclassified continuation is oversized", () => {
    const { written, push, end } = capture();
    push(`ERROR ${SENTINEL}-header\n`);
    push(`${SENTINEL.padEnd(5000, "x")}\n`);
    push("\n");
    end();
    expect(written).toEqual([OMITTED]);
    expect(JSON.stringify(written)).not.toContain("SENTINEL");
  });

  it.each(["single-chunk", "split"] as const)(
    "recognizes a separate %s oversized ERROR line as a boundary",
    (mode) => {
      const { written, push, end } = capture();
      push(
        mode === "single-chunk"
          ? `ERROR ${SENTINEL}-header\n`
          : `${JSON.stringify({ level: "error", msg: `${SENTINEL}-header` })}\n`,
      );
      if (mode === "single-chunk") {
        push(`ERROR ${SENTINEL.padEnd(5000, "x")}\n`);
      } else {
        push(`ERROR ${SENTINEL.padEnd(3000, "x")}`);
        push(`${SENTINEL.padEnd(2000, "x")}\n`);
      }
      push(`ERROR ${SENTINEL}-after\n`);
      push("\n");
      end();
      expect(JSON.stringify(written)).not.toContain("SENTINEL");
      expect(written).toEqual([VALID, OMITTED, VALID]);
    },
  );

  it("keeps a pending JSON record before a split oversized ERROR", () => {
    const { written, push, end } = capture();
    push(`${JSON.stringify({ level: "warn", msg: SENTINEL })}\n`);
    push(`ERROR ${SENTINEL.padEnd(3000, "x")}`);
    push(`${SENTINEL.padEnd(2000, "x")}\n`);
    push(`ERROR ${SENTINEL}-after\n`);
    push("\n");
    end();
    expect(JSON.stringify(written)).not.toContain("SENTINEL");
    expect(written).toEqual([
      { code: "opencode.stderr", kind: "log_record", nativeLevel: "warn" },
      OMITTED,
      VALID,
    ]);
  });

  it("still omits an oversized record whose tail is unclassifiable", () => {
    const { written, push, end } = capture();
    push(SENTINEL.padEnd(5000, "x"));
    push(`${SENTINEL}-tail\n`);
    push(`${SENTINEL}-more\n`);
    push("\n");
    end();
    expect(written).toEqual([OMITTED]);
    expect(JSON.stringify(written)).not.toContain("SENTINEL");
  });

  it("counts repeated oversized records and keeps the per-launch budget", () => {
    const { written, push, end } = capture(1024);
    for (let index = 0; index < 20; index += 1) {
      push(SENTINEL.padEnd(5000, "x"));
      push(`ERROR ${SENTINEL}-${index}\n`);
      push("\n");
    }
    end();
    expect(written[0]).toEqual(OMITTED);
    expect(written.at(-1)).toEqual({ code: "opencode.stderr.limit", limitBytes: 1024 });
    expect(written.filter((fields) => fields.code === "opencode.stderr.limit")).toHaveLength(1);
    expect(JSON.stringify(written)).not.toContain("SENTINEL");
  });
});
