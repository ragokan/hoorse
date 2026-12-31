import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "bun:test";
import { resolveDaemonVersion } from "./daemon-version.js";
import { createLogger, createRootLogger, resolveLogConfig } from "./logger.js";
import { captureDiagnosticRecords, nativeDiagnostic } from "./diagnostic-records.js";
import { DaemonProblemStore } from "./problem-log/store.js";
import { removeAfter } from "../../../../test-utils/remove-after.js";

const repoRoot = path.resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const loggerModuleUrl = new URL("./logger.ts", import.meta.url).href;

async function runLoggerFixture(source: string): Promise<{ stdout: string; stderr: string }> {
  const tempDir = await mkdtemp(path.join(tmpdir(), "hoorse-logger-fixture-"));
  using _removal = removeAfter(tempDir);
  const runnerPath = path.join(tempDir, "runner.mjs");
  await writeFile(
    runnerPath,
    `
      import { createRootLogger } from ${JSON.stringify(loggerModuleUrl)};

      ${source}
    `,
  );

  const child = spawn(process.execPath, [runnerPath], {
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
    using _removal = removeAfter(hoorseHome);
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
  const VALID = { code: "daemon.manager.output", kind: "log_record", nativeLevel: "error" };
  const OMITTED = { code: "daemon.manager.output.omitted", reason: "oversized", count: 1 };

  function capture(budget = 64 * 1024) {
    const written: Record<string, unknown>[] = [];
    const records = captureDiagnosticRecords({
      secrets: [],
      budget,
      describe: nativeDiagnostic,
      write: (fields) => written.push(fields),
    });
    return {
      written,
      push: (chunk: string) => records.push(chunk),
      end: () => records.end(),
    };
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
      { code: "daemon.manager.output", kind: "log_record", nativeLevel: "warn" },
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
    expect(written.at(-1)).toEqual({ code: "daemon.manager.output.limit", limitBytes: 1024 });
    expect(written.filter((fields) => fields.code === "daemon.manager.output.limit")).toHaveLength(
      1,
    );
    expect(JSON.stringify(written)).not.toContain("SENTINEL");
  });
});

describe("createLogger", () => {
  it("writes pino-compatible records and filters below the configured level", () => {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger(
      { level: "debug" },
      { write: (line) => lines.push(JSON.parse(line)) },
    );

    expect(logger.isLevelEnabled("trace")).toBe(false);
    expect(logger.isLevelEnabled("debug")).toBe(true);
    expect(logger.isLevelEnabled("fatal")).toBe(true);
    logger.trace("dropped");
    logger.debug({ answer: 42 }, "kept");
    logger.child({ module: "child" }).info("child line");
    logger.warn({ secret: "value" });

    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      level: 20,
      time: expect.any(Number),
      pid: process.pid,
      hostname: expect.any(String),
      answer: 42,
      msg: "kept",
    });
    expect(lines[1]).toMatchObject({ level: 30, module: "child", msg: "child line" });
    expect(lines[2]).toMatchObject({ level: 40, secret: "value" });
    expect(lines[2]).not.toHaveProperty("msg");
  });

  it("redacts authorization and sec-websocket-protocol fields without changing the input", () => {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger(
      { level: "trace" },
      { write: (line) => lines.push(JSON.parse(line)) },
    );
    const input = {
      authorization: "top-secret",
      Authorization: "top-secret-2",
      "sec-websocket-protocol": "hoorse.bearer.top",
      "Sec-WebSocket-Protocol": "hoorse.bearer.top2",
      headers: {
        authorization: "header-secret",
        Authorization: "header-secret-2",
        "sec-websocket-protocol": "hoorse.bearer.header",
        "Sec-WebSocket-Protocol": "hoorse.bearer.header2",
        keep: "visible",
      },
      req: {
        method: "GET",
        headers: {
          authorization: "req-secret",
          "Sec-WebSocket-Protocol": "hoorse.bearer.req",
          keep: 2,
        },
      },
      nested: { headers: { authorization: "not-a-configured-path" } },
    };

    logger.info(input, "request");
    logger.child({ headers: { authorization: "child-secret", keep: true } }).warn("child");
    logger.warn({ error: undefined, err: undefined, safe: "ok" }, "no secrets");

    const line = lines[0];
    expect(line).not.toHaveProperty("authorization");
    expect(line).not.toHaveProperty("Authorization");
    expect(line).not.toHaveProperty("sec-websocket-protocol");
    expect(line).not.toHaveProperty("Sec-WebSocket-Protocol");
    expect(line.headers).toEqual({ keep: "visible" });
    expect(line.req).toEqual({ method: "GET", headers: { keep: 2 } });
    expect(line.nested).toEqual({ headers: { authorization: "not-a-configured-path" } });
    expect(JSON.stringify(line)).not.toContain("secret");
    expect(input.authorization).toBe("top-secret");
    expect(input.headers.authorization).toBe("header-secret");
    expect(lines[1]).toMatchObject({ level: 40, headers: { keep: true }, msg: "child" });
    expect(JSON.stringify(lines[1])).not.toContain("child-secret");
  });

  it("serializes err and error values like pino-std-serializers", () => {
    type SerializedLine = Record<string, unknown> & {
      err?: { type?: string; message?: string; stack?: string; code?: string };
      error?: { type?: string; message?: string; stack?: string; code?: string };
    };
    const lines: SerializedLine[] = [];
    const logger = createLogger(
      { level: "error" },
      { write: (line) => lines.push(JSON.parse(line)) },
    );
    const inner = new Error("inner");
    (inner as Error & { code?: string }).code = "EINNER";
    const outer = new Error("outer", { cause: inner });
    (outer as Error & { code?: string }).code = "EOUTER";

    logger.error({ err: outer }, "failed");
    logger.error(new Error("direct"));
    logger.error({ error: new TypeError("wrapped"), detail: 1 }, "wrapped message");
    logger.error({ err: { message: "plain with msg" } });

    expect(lines[0].err).toMatchObject({
      type: "Error",
      message: "outer: inner",
      code: "EOUTER",
    });
    expect(lines[0].err?.stack).toContain("Error: outer");
    expect(lines[0].err?.stack).toContain("caused by: Error: inner");
    expect(lines[0].msg).toBe("failed");
    expect(lines[1].err).toMatchObject({ type: "Error", message: "direct" });
    expect(lines[1].msg).toBe("direct");
    expect(lines[2].error).toMatchObject({ type: "TypeError", message: "wrapped" });
    expect(lines[2].detail).toBe(1);
    expect(lines[2].msg).toBe("wrapped message");
    expect(lines[3].msg).toBe("plain with msg");
  });

  it("handles circular values, BigInt and unsupported field types without throwing", () => {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger(
      { level: "info" },
      { write: (line) => lines.push(JSON.parse(line)) },
    );
    const circular: Record<string, unknown> = { name: "loop" };
    circular.self = circular;
    logger.info(
      {
        circular,
        big: 9007199254740993n,
        date: new Date("2026-01-02T03:04:05.000Z"),
        pattern: /x/,
        skipped: undefined,
        callback: () => {},
      },
      "types",
    );
    const line = lines[0];
    expect(line.circular).toEqual({ name: "loop", self: "[Circular]" });
    expect(line.big).toBe(9007199254740992);
    expect(line.date).toBe("2026-01-02T03:04:05.000Z");
    expect(line.pattern).toEqual({});
    expect(line).not.toHaveProperty("skipped");
    expect(line).not.toHaveProperty("callback");
  });

  it("flush waits for the destination flush callback", async () => {
    const lines: string[] = [];
    let finishFlush: (() => void) | undefined;
    const logger = createLogger(
      { level: "info" },
      {
        write: (line) => lines.push(line),
        flush: (callback) => {
          finishFlush = () => callback?.();
        },
      },
    );
    logger.info("queued");
    let flushed = false;
    const pending = new Promise<void>((resolve) => {
      logger.flush(() => {
        flushed = true;
        resolve();
      });
    });
    expect(flushed).toBe(false);
    finishFlush?.();
    await pending;
    expect(flushed).toBe(true);
    expect(lines).toHaveLength(1);
  });
});
