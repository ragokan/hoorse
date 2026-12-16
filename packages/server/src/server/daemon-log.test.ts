import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  appendDaemonLogRecord,
  createDurableLog,
  parseDaemonLogMaxSize,
  resolveDaemonLogFile,
} from "./daemon-log.js";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function makeHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "daemon-log-"));
  homes.push(home);
  return home;
}

// 25 bytes including the newline, so four lines reach 100 bytes exactly.
function line(index: number): string {
  return `L${String(index).padStart(3, "0")}:${"x".repeat(19)}\n`;
}

async function listLog(directory: string): Promise<{ active: string; rotated: string[] }> {
  const names = (await readdir(directory)).sort();
  const rotated = names.filter((name) => /^\d{8}-\d{4}(?:-\d+)?-daemon\.log$/.test(name));
  return { active: "daemon.log", rotated };
}

describe("daemon log", () => {
  test("parses sizes like rotating-file-stream and resolves defaults", () => {
    expect(parseDaemonLogMaxSize("10m")).toBe(10 * 1024 * 1024);
    expect(parseDaemonLogMaxSize("2K")).toBe(2048);
    expect(parseDaemonLogMaxSize("100b")).toBe(100);
    expect(parseDaemonLogMaxSize("1G")).toBe(1024 ** 3);
    expect(parseDaemonLogMaxSize("nonsense")).toBe(10 * 1024 * 1024);
    expect(
      resolveDaemonLogFile(
        "/home/owner",
        {},
        { HOORSE_LOG_ROTATE_SIZE: "4K", HOORSE_LOG_ROTATE_COUNT: "5" },
      ),
    ).toEqual({
      path: path.resolve("/home/owner", "daemon.log"),
      rotate: { maxSize: "4K", maxFiles: 5 },
    });
  });

  test("appends to an existing log and flush drains without closing", async () => {
    const home = await makeHome();
    const logPath = path.join(home, "daemon.log");
    await writeFile(logPath, `${line(0)}${line(1)}`);
    const log = createDurableLog(
      { path: logPath, rotate: { maxSize: "10m", maxFiles: 3 } },
      () => {},
    );
    log.write(line(2));
    await log.flush();
    expect(await readFile(logPath, "utf8")).toBe(`${line(0)}${line(1)}${line(2)}`);
    log.write(line(3));
    await log.close();
    expect(await readFile(logPath, "utf8")).toBe(`${line(0)}${line(1)}${line(2)}${line(3)}`);
    // Once closed, writes are ignored.
    log.write(line(4));
    await log.close();
    expect(await readFile(logPath, "utf8")).toBe(`${line(0)}${line(1)}${line(2)}${line(3)}`);
  });

  test("rotates at the size boundary, keeps whole lines, and retains maxFiles rotations", async () => {
    const home = await makeHome();
    const logPath = path.join(home, "daemon.log");
    const log = createDurableLog(
      { path: logPath, rotate: { maxSize: "100B", maxFiles: 2 } },
      () => {},
    );
    for (let index = 0; index < 3; index += 1) log.write(line(index));
    await log.flush();
    expect((await stat(logPath)).size).toBe(75);
    expect((await listLog(home)).rotated).toEqual([]);

    // The fourth line reaches 100 bytes: the active file rotates after the whole line is written.
    log.write(line(3));
    await log.flush();
    expect((await stat(logPath)).size).toBe(0);
    const first = (await listLog(home)).rotated;
    expect(first).toHaveLength(1);
    expect(await readFile(path.join(home, first[0]!), "utf8")).toBe(
      line(0) + line(1) + line(2) + line(3),
    );

    for (let index = 4; index < 8; index += 1) log.write(line(index));
    await log.flush();
    expect((await listLog(home)).rotated).toHaveLength(2);
    expect((await stat(logPath)).size).toBe(0);

    log.write(line(8));
    await log.flush();
    expect((await stat(logPath)).size).toBe(25);
    for (let index = 9; index < 12; index += 1) log.write(line(index));
    await log.flush();
    // Rotating a third time drops the oldest rotation.
    const retained = (await listLog(home)).rotated;
    expect(retained).toHaveLength(2);
    const history = (await readFile(path.join(home, "daemon.log.txt"), "utf8"))
      .trim()
      .split("\n")
      .map((name) => path.basename(name));
    expect(history.sort()).toEqual([...retained].sort());
    const contents = await Promise.all(
      retained.map(async (name) =>
        (await readFile(path.join(home, name), "utf8")).trim().split("\n"),
      ),
    );
    for (const lines of contents) expect(lines.every((entry) => entry.length === 24)).toBe(true);
    expect(contents.flat().sort()).toEqual(
      [line(4), line(5), line(6), line(7), line(8), line(9), line(10), line(11)]
        .map((entry) => entry.trim())
        .sort(),
    );
    await log.close();
  });

  test("rotates an oversized existing log before appending the next line", async () => {
    const home = await makeHome();
    const logPath = path.join(home, "daemon.log");
    const existing = Array.from({ length: 6 }, (_, index) => line(index)).join("");
    await writeFile(logPath, existing);
    const log = createDurableLog(
      { path: logPath, rotate: { maxSize: "100B", maxFiles: 3 } },
      () => {},
    );
    log.write(line(6));
    await log.flush();
    expect(await readFile(logPath, "utf8")).toBe(line(6));
    const rotated = (await listLog(home)).rotated;
    expect(rotated).toHaveLength(1);
    expect(await readFile(path.join(home, rotated[0]!), "utf8")).toBe(existing);
    await log.close();
  });

  test("reports one write failure and resumes once the path is writable again", async () => {
    const home = await makeHome();
    const logPath = path.join(home, "daemon.log");
    await mkdir(logPath);
    const failures: string[] = [];
    const log = createDurableLog(
      { path: logPath, rotate: { maxSize: "10m", maxFiles: 3 } },
      (message) => failures.push(message),
    );
    log.write(line(0));
    log.write(line(1));
    await log.flush();
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(`Cannot write ${logPath}`);
    await rm(logPath, { recursive: true, force: true });
    log.write(line(2));
    await log.flush();
    expect(await readFile(logPath, "utf8")).toBe(line(2));
    await log.close();
  });

  test("a process that logs and exits drains the line queued just before exit", async () => {
    const home = await makeHome();
    const runner = path.join(home, "exit-runner.ts");
    await writeFile(
      runner,
      `import path from "node:path";
import { createDurableLog } from ${JSON.stringify(new URL("./daemon-log.ts", import.meta.url).href)};
const home = process.argv[2]!;
const durableLog = createDurableLog({ path: path.join(home, "daemon.log"), rotate: { maxSize: "10m", maxFiles: 3 } }, (message) => process.stderr.write(message + "\\n"));
durableLog.write(JSON.stringify({ level: 30, msg: "shutdown line" }) + "\\n");
void durableLog.close().then(() => process.exit(0));
`,
    );
    const child = spawnSync(process.execPath, [runner, home], {
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(await readFile(path.join(home, "daemon.log"), "utf8")).toContain("shutdown line");
  });

  test("appendDaemonLogRecord writes a complete JSON line", async () => {
    const home = await makeHome();
    const logPath = path.join(home, "daemon.log");
    appendDaemonLogRecord(logPath, 30, "Lifecycle", { phase: "dispatched" });
    const record = JSON.parse(await readFile(logPath, "utf8"));
    expect(record).toMatchObject({
      level: 30,
      pid: process.pid,
      name: "Daemon",
      msg: "Lifecycle",
      phase: "dispatched",
    });
    expect(typeof record.time).toBe("number");
  });
});
