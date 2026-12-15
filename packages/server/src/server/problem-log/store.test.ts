import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { createRootLogger } from "../logger.js";
import type { ProblemEntry } from "@hoorse/protocol/problem-log";
import { DaemonProblemStore, PROBLEM_LOG_FILE_NAME } from "./store.js";

const homes: string[] = [];
const stores: DaemonProblemStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function makeHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "problem-log-"));
  homes.push(home);
  return home;
}

function loggerFor(problemLog: DaemonProblemStore) {
  // Errors only on the console, so the test output stays quiet; the problem log still gets warn.
  return createRootLogger({ log: { console: { level: "error" } } }, { problemLog });
}

// The tests record problems at fixed 2026-10/11 dates; this clock keeps them inside their week.
const TEST_NOW = new Date("2026-11-01T00:00:00.000Z");

function storeFor(home: string, now: () => Date = () => TEST_NOW): DaemonProblemStore {
  const store = new DaemonProblemStore({
    hoorseHome: home,
    now,
    reportWriteFailure: (error) => {
      throw error;
    },
  });
  stores.push(store);
  return store;
}

describe("daemon problem log", () => {
  test("moves a store over the byte budget aside instead of reading it", () => {
    const home = makeHome();
    const filePath = path.join(home, PROBLEM_LOG_FILE_NAME);
    const daemonEntry: ProblemEntry = {
      id: "oversize-id",
      level: "warn",
      source: "daemon",
      message: "oversize",
      stack: null,
      count: 1,
      firstSeenAt: TEST_NOW.toISOString(),
      lastSeenAt: TEST_NOW.toISOString(),
      contexts: [],
    };
    const oversize = JSON.stringify({
      version: 1,
      daemon: { version: 1, refused: 0, entries: [daemonEntry] },
      retiredBatches: [{ clientId: "c".repeat(9 * 1024 * 1024), batchIds: ["b"] }],
    });
    writeFileSync(filePath, oversize);

    const store = storeFor(home);

    const moved = readdirSync(home).filter((name) => name.includes(".unreadable-"));
    expect(moved).toHaveLength(1);
    expect(readFileSync(path.join(home, moved[0]!), "utf8")).toBe(oversize);
    expect(store.list().daemon.entries.map((entry) => entry.message)).not.toContain("oversize");
    expect(store.list().daemon.entries[0]?.contexts[0]?.fields.movedTo).toContain(".unreadable-");
  });

  test("keeps warnings and errors with their stacks and causes, not info", () => {
    const home = makeHome();
    const store = storeFor(home);
    const logger = loggerFor(store).child({ module: "agent-manager" });

    logger.info("Agent started");
    const cause = Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    logger.error(
      { err: new Error("Could not save the agent", { cause }), agentId: "agent-1" },
      "Agent persistence failed",
    );
    logger.warn({ error: new Error("stdout closed"), threadId: "t-1" }, "Worker stdout ended");

    const { daemon } = store.list();
    expect(daemon.entries.map((entry) => entry.level).sort()).toEqual(["error", "warn"]);
    // Annotated, so ArkType's precompiler can tell no Type is read.
    const failure: ProblemEntry | undefined = daemon.entries.find(
      (entry) => entry.level === "error",
    );
    expect(failure?.source).toBe("daemon");
    expect(failure?.message).toBe(
      "Agent persistence failed: Could not save the agent: ENOSPC: no space left on device",
    );
    expect(failure?.stack).toContain("Error: Could not save the agent\n    at ");
    expect(failure?.stack).toContain("Caused by: Error: ENOSPC: no space left on device");
    expect(failure?.contexts[0]?.fields).toMatchObject({
      agentId: "agent-1",
      module: "agent-manager",
    });
    // `{ error }` serializes with its stack too.
    const warning = daemon.entries.find((entry) => entry.level === "warn");
    expect(warning?.stack).toContain("Error: stdout closed\n    at ");
  });

  test("groups a repeated warning into one entry with a count", () => {
    const home = makeHome();
    const store = storeFor(home);
    const logger = loggerFor(store);
    for (let index = 0; index < 25; index += 1) {
      logger.warn({ durationMs: 1000 + index, requestType: "fetch_agents" }, "ws_slow_request");
    }
    const { daemon } = store.list();
    expect(daemon.entries).toHaveLength(1);
    expect(daemon.entries[0]?.count).toBe(25);
    expect(daemon.entries[0]?.contexts).toHaveLength(5);
  });

  test("redacts secrets in the message, the stack and the fields", () => {
    const home = makeHome();
    const store = storeFor(home);
    loggerFor(store).warn(
      { password: "hunter2", url: "wss://relay.example/ws?token=abc123def" },
      "Rejected login with password=hunter2",
    );
    const text = JSON.stringify(store.list());
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("abc123def");
  });

  test("keeps a flag logged under a secret-like name, so a warning says whether credentials came", () => {
    const home = makeHome();
    const store = storeFor(home);
    loggerFor(store).warn(
      { path: "/api/status", hasToken: false, token: "abc123def" },
      "Rejected HTTP request with invalid daemon password",
    );
    const [entry] = store.list().daemon.entries;
    expect(entry?.contexts[0]?.fields).toMatchObject({
      path: "/api/status",
      hasToken: "false",
      token: "[redacted]",
    });
  });

  test("redacts a number or bigint logged under a secret-like name", () => {
    const home = makeHome();
    const store = storeFor(home);
    loggerFor(store).warn(
      { password: 123456, token: 847291, apiKey: 12345n, hasPassword: true },
      "Rejected login",
    );
    const text = JSON.stringify(store.list());
    expect(text).not.toContain("123456");
    expect(text).not.toContain("847291");
    expect(text).not.toContain("12345");
    expect(store.list().daemon.entries[0]?.contexts[0]?.fields).toMatchObject({
      password: "[redacted]",
      token: "[redacted]",
      apiKey: "[redacted]",
      hasPassword: "true",
    });
  });

  test("survives a restart, and delete and clear reach the file", async () => {
    const home = makeHome();
    const first = storeFor(home);
    const logger = loggerFor(first);
    logger.warn("first warning");
    logger.error({ err: new Error("boom") }, "second problem");
    await first.flush();

    const second = storeFor(home);
    const entries = second.list().daemon.entries;
    expect(entries.map((entry) => entry.message).sort()).toEqual([
      "first warning",
      "second problem: boom",
    ]);

    const warning = entries.find((entry) => entry.message === "first warning");
    expect(second.delete({ kind: "daemon" }, [warning!.id])).toEqual([warning!.id]);
    await second.flush();
    expect(
      storeFor(home)
        .list()
        .daemon.entries.map((entry) => entry.message),
    ).toEqual(["second problem: boom"]);

    second.clear();
    await second.flush();
    expect(storeFor(home).list().daemon.entries).toEqual([]);
  });

  test("writes a fatal entry before returning, since the process exits next", () => {
    const home = makeHome();
    const store = storeFor(home);
    loggerFor(store).fatal({ err: new Error("worker crashed") }, "Uncaught exception");

    const file = JSON.parse(readFileSync(path.join(home, PROBLEM_LOG_FILE_NAME), "utf8"));
    expect(file.daemon.entries[0].message).toBe("Uncaught exception: worker crashed");
    expect(file.daemon.entries[0].stack).toContain("Error: worker crashed\n    at ");
  });

  test("moves an unreadable file aside instead of deleting it", () => {
    const home = makeHome();
    writeFileSync(path.join(home, PROBLEM_LOG_FILE_NAME), "{ not json");

    const store = storeFor(home);

    const moved = readdirSync(home).filter((name) => name.includes(".unreadable-"));
    expect(moved).toHaveLength(1);
    expect(readFileSync(path.join(home, moved[0]!), "utf8")).toBe("{ not json");
    expect(store.list().daemon.entries[0]?.contexts[0]?.fields.movedTo).toContain(".unreadable-");
    // The notice about the move is kept like any other problem.
    store.flushSync();
    expect(existsSync(path.join(home, PROBLEM_LOG_FILE_NAME))).toBe(true);
  });

  test("a flush answers only once the file holds everything recorded before it", async () => {
    const home = makeHome();
    const store = storeFor(home);
    const filePath = path.join(home, PROBLEM_LOG_FILE_NAME);
    const record = (message: string) => store.record({ level: "warn", source: "daemon", message });

    record("a");
    const first = store.flush();
    record("b");
    const second = store.flush();
    record("c");
    const third = store.flush();

    expect(await third).toBe(true);
    expect(messagesInFile(filePath).sort()).toEqual(["a", "b", "c"]);
    await first;
    await second;
  });

  // Permissions don't stop root, so the store couldn't be broken this way there.
  test.skipIf(process.getuid?.() === 0)(
    "a store that can neither read nor move aside its file keeps problems in memory and reports the flush failed",
    async () => {
      const home = makeHome();
      writeFileSync(path.join(home, PROBLEM_LOG_FILE_NAME), "{ not json");
      chmodSync(home, 0o500);
      try {
        const failures: unknown[] = [];
        const store = new DaemonProblemStore({
          hoorseHome: home,
          now: () => TEST_NOW,
          reportWriteFailure: (error) => failures.push(error),
        });
        stores.push(store);

        store.record({ level: "warn", source: "daemon", message: "only in memory" });

        expect(await store.flush()).toBe(false);
        expect(failures).toHaveLength(1);
        expect(store.list().daemon.entries.map((entry) => entry.message)).toEqual([
          "only in memory",
        ]);
        expect(readFileSync(path.join(home, PROBLEM_LOG_FILE_NAME), "utf8")).toBe("{ not json");
      } finally {
        chmodSync(home, 0o700);
      }
    },
  );

  test("the final snapshot written at shutdown survives an earlier write still finishing", async () => {
    const home = makeHome();
    const store = storeFor(home);
    store.record({ level: "warn", source: "daemon", message: "first" });
    const writing = store.flush();
    store.record({ level: "warn", source: "daemon", message: "second" });
    store.close();
    await writing;

    expect(messagesInFile(path.join(home, PROBLEM_LOG_FILE_NAME)).sort()).toEqual([
      "first",
      "second",
    ]);
  });
});

function messagesInFile(filePath: string): string[] {
  const file = JSON.parse(readFileSync(filePath, "utf8")) as {
    daemon: { entries: ProblemEntry[] };
  };
  return file.daemon.entries.map((entry) => entry.message);
}

describe("expiry", () => {
  const day = 24 * 60 * 60 * 1000;

  test("what stopped recurring goes on the next read, and is gone from the file too", async () => {
    const home = makeHome();
    const first = storeFor(home, () => new Date("2026-11-01T00:00:00.000Z"));
    first.record({
      level: "warn",
      source: "daemon",
      message: "Monitor failed",
      at: new Date("2026-11-01T00:00:00.000Z"),
    });
    first.record({
      level: "warn",
      source: "daemon",
      message: "Events unavailable",
      at: new Date("2026-11-08T00:00:00.000Z"),
    });
    await first.flush();

    const later = storeFor(home, () => new Date("2026-11-10T00:00:00.000Z"));

    expect(later.list().daemon.entries.map((entry) => entry.message)).toEqual([
      "Events unavailable",
    ]);
    await later.flush();
    expect(messagesInFile(path.join(home, PROBLEM_LOG_FILE_NAME))).toEqual(["Events unavailable"]);
  });

  test("an error outlives a warning, and a recurring warning is renewed", () => {
    const home = makeHome();
    let now = new Date("2026-11-01T00:00:00.000Z");
    const store = storeFor(home, () => now);
    store.record({ level: "warn", source: "daemon", message: "Recurring warning", at: now });
    store.record({ level: "error", source: "daemon", message: "Lasting error", at: now });
    now = new Date(now.getTime() + 8 * day);
    // The warning happens again on day 8; the error was last seen on day 0.
    store.record({ level: "warn", source: "daemon", message: "Recurring warning", at: now });
    expect(
      store
        .list()
        .daemon.entries.map((entry) => `${entry.level}:${entry.message}`)
        .sort(),
    ).toEqual(["error:Lasting error", "warn:Recurring warning"]);
    now = new Date(now.getTime() + 25 * day);
    expect(store.list().daemon.entries.map((entry) => entry.message)).toEqual([]);
  });
});
