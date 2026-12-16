import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DaemonProblemStore } from "./problem-log/store.js";
import { installProcessFailureCapture } from "./process-failures.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function makeHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "process-failures-"));
  homes.push(home);
  return home;
}

const storeModule = new URL("./problem-log/store.ts", import.meta.url).href;
const loggerModule = new URL("./logger.ts", import.meta.url).href;
const captureModule = new URL("./process-failures.ts", import.meta.url).href;
const daemonLogModule = new URL("./daemon-log.ts", import.meta.url).href;

// A real daemon-shaped process: the real problem store behind the real logger, the real handlers
// and the failure thrown through the channel under test. The parent reads what reached the store.
function runChannel(channel: string): { status: number | null; problems: string; stderr: string } {
  const home = makeHome();
  const runner = path.join(home, "runner.ts");
  writeFileSync(
    runner,
    `
    import { DaemonProblemStore } from ${JSON.stringify(storeModule)};
    import { createRootLogger } from ${JSON.stringify(loggerModule)};
    import { installProcessFailureCapture } from ${JSON.stringify(captureModule)};
    const [home, channel] = process.argv.slice(2);
    const problemLog = new DaemonProblemStore({ hoorseHome: home });
    const logger = createRootLogger(undefined, { problemLog, destination: { write() {} } });
    const capture = installProcessFailureCapture({ logger });
    // Pending timers keep the process alive past the failure, as a daemon's sockets would.
    setInterval(() => {}, 1000);
    if (channel === "timer") setTimeout(() => { throw new Error("daemon timer fixture"); }, 0);
    if (channel === "event-emitter") {
      new (require("node:events").EventEmitter)().emit("error", new Error("daemon emitter fixture"));
    }
    if (channel === "rejection") void Promise.reject(new Error("daemon rejection fixture"));
    if (channel === "startup") capture.fail(new Error("daemon startup fixture"), "Daemon failed to start");
    if (channel === "warning") {
      process.emitWarning("Possible EventEmitter memory leak fixture", "MaxListenersExceededWarning");
      setTimeout(() => { problemLog.flushSync(); process.exit(0); }, 50);
    }
    `,
  );
  const child = spawnSync(process.execPath, [runner, home, channel], {
    encoding: "utf8",
    timeout: 20_000,
  });
  const store = new DaemonProblemStore({ hoorseHome: home });
  const problems = JSON.stringify(store.list().daemon);
  store.close();
  return { status: child.status, problems, stderr: child.stderr };
}

describe("daemon process failure capture", () => {
  for (const [channel, expected] of [
    ["timer", "Uncaught exception — daemon crashing"],
    ["event-emitter", "Uncaught exception — daemon crashing"],
    ["rejection", "Unhandled promise rejection — daemon crashing"],
    ["startup", "Daemon failed to start"],
  ] as const) {
    test(`a failure through the ${channel} channel reaches the problem store and still ends the process`, () => {
      const run = runChannel(channel);
      // launchd restarts a crashed daemon only if the daemon exits.
      expect(run.status).toBe(1);
      expect(run.problems).toContain(expected);
      expect(run.problems).toContain('"level":"error"');
      expect(run.problems).toContain(
        `daemon ${channel === "event-emitter" ? "emitter" : channel} fixture`,
      );
      expect(run.stderr).toContain(
        `daemon ${channel === "event-emitter" ? "emitter" : channel} fixture`,
      );
    });
  }

  test("a Node runtime warning reaches the problem store as a warning and does not end the process", () => {
    const run = runChannel("warning");
    expect(run.status).toBe(0);
    expect(run.problems).toContain(
      "Node runtime warning: Possible EventEmitter memory leak fixture",
    );
    expect(run.problems).toContain('"level":"warn"');
  });

  test("an error the caller already logged is not logged a second time, and exit happens once", async () => {
    const target = new EventEmitter();
    const fatal: unknown[] = [];
    const exits: number[] = [];
    const capture = installProcessFailureCapture({
      logger: { fatal: (...args: unknown[]) => fatal.push(args), warn() {} } as never,
      exit: (code) => exits.push(code),
      stderr: () => {},
      target,
      graceMs: 5,
    });
    const error = new Error("listen failed");
    capture.logged(error);
    capture.fail(error, "Daemon failed to start");
    expect(fatal).toEqual([]);
    capture.fail(new Error("second failure"), "Uncaught exception — daemon crashing");
    target.emit("unhandledRejection", new Error("third failure"));
    expect(fatal).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(exits).toEqual([1]);
    capture.dispose();
    expect(target.listenerCount("uncaughtException")).toBe(0);
  });

  test("a logger that throws cannot stop the process from ending", async () => {
    const target = new EventEmitter();
    const exits: number[] = [];
    const written: string[] = [];
    installProcessFailureCapture({
      logger: {
        fatal() {
          throw new Error("logger failed");
        },
        warn() {},
      } as never,
      exit: (code) => exits.push(code),
      stderr: (text) => written.push(text),
      target,
      graceMs: 5,
    });
    target.emit("uncaughtException", new Error("original failure"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(exits).toEqual([1]);
    expect(written.join("")).toContain("original failure");
  });

  test("a crash drains the fatal daemon.log line before the process exits", () => {
    const home = makeHome();
    const runner = path.join(home, "crash-runner.ts");
    writeFileSync(
      runner,
      `
      import path from "node:path";
      import { createDurableLog } from ${JSON.stringify(daemonLogModule)};
      import { createRootLogger } from ${JSON.stringify(loggerModule)};
      import { installProcessFailureCapture } from ${JSON.stringify(captureModule)};
      const home = process.argv[2]!;
      const durableLog = createDurableLog(
        { path: path.join(home, "daemon.log"), rotate: { maxSize: "10m", maxFiles: 3 } },
        (message) => process.stderr.write(message + "\\n"),
      );
      const logger = createRootLogger(undefined, {
        destination: {
          write(line) {
            durableLog.write(line);
          },
          flush(callback) {
            void durableLog.flush().then(() => callback?.());
          },
        },
      });
      const closeLog = () =>
        Promise.race([
          durableLog.close(),
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]);
      installProcessFailureCapture({
        logger,
        exit: (code) => {
          void closeLog().then(() => process.exit(code));
        },
      });
      setInterval(() => {}, 1000);
      setTimeout(() => {
        throw new Error("daemon crash flush fixture");
      }, 0);
      `,
    );
    const child = spawnSync(process.execPath, [runner, home], {
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(child.status, child.stderr).toBe(1);
    const records = readFileSync(path.join(home, "daemon.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const fatal = records.find((record) => record.level === 60);
    expect(fatal).toMatchObject({
      level: 60,
      msg: "Uncaught exception — daemon crashing",
      err: { type: "Error", message: "daemon crash flush fixture" },
    });
  });
});
