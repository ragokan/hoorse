import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { marksDatabase } from "./marks-database";
import { openMarksStore } from "./marks-store";
import { removeAfter } from "../../test-utils/remove-after";
import { closing } from "../../test-utils/closing";

test("two processes compete for slot 20 in the same database", async () => {
  const root = await mkdtemp(join(tmpdir(), "oi-marks-race-"));
  const file = join(root, "marks.sqlite");
  const store = openMarksStore(file);
  const code = `
    import { openMarksStore } from ${JSON.stringify(join(import.meta.dir, "marks-store.ts"))};
    const store = openMarksStore(process.argv[1]);
    console.log("ready");
    await Bun.stdin.text();
    try {
      const change = store.apply(process.argv[2], { op: "pin.set", pinned: true });
      console.log(change === null ? "pin_limit" : "pinned");
    } finally {
      store.close();
    }
  `;
  const children = [];
  try {
    for (let i = 0; i < 19; i++) store.apply(`existing-${i}`, { op: "pin.set", pinned: true });
    for (const id of ["device-a", "device-b"]) {
      const child = Bun.spawn([process.execPath, "-e", code, file, id], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      });
      children.push({ child, output: child.stdout.getReader() });
    }
    const ready = await Promise.all(children.map(({ output }) => output.read()));
    for (const row of ready) expect(new TextDecoder().decode(row.value)).toBe("ready\n");
    await Promise.all(children.map(({ child }) => child.stdin.end()));
    const outcomes = await Promise.all(
      children.map(async ({ child, output }) => {
        expect(await child.exited).toBe(0);
        return new TextDecoder().decode((await output.read()).value).trim();
      }),
    );
    expect(outcomes.sort()).toEqual(["pin_limit", "pinned"]);
    const snapshot = store.snapshot();
    expect(snapshot.revision).toBe(20);
    expect(snapshot.rows).toHaveLength(20);
    expect(snapshot.rows.filter(({ sessionID }) => sessionID.startsWith("device-"))).toHaveLength(
      1,
    );
  } finally {
    for (const { child } of children) if (child.exitCode === null) child.kill();
    await Promise.all(children.map(({ child }) => child.exited));
    store.close();
    await rm(root, { recursive: true });
  }
});

test("a failed row write rolls back the revision and releases the slot", async () => {
  const root = await mkdtemp(join(tmpdir(), "oi-marks-rollback-"));
  const file = join(root, "marks.sqlite");
  using _removal = removeAfter(root);
  await using store = closing(openMarksStore(file));
  using injector = new Database(file);
  const before = store.snapshot();
  injector.exec(`
      CREATE TRIGGER reject_pin BEFORE INSERT ON marks WHEN NEW.sessionID = 'fault'
      BEGIN SELECT RAISE(ABORT, 'injected row write failure'); END;
    `);
  expect(() => store.apply("fault", { op: "pin.set", pinned: true })).toThrow(
    "injected row write failure",
  );
  expect(store.snapshot()).toEqual(before);
  expect(store.changeSince(before.revision)).toBeUndefined();
  expect(store.apply("other", { op: "pin.set", pinned: true })?.revision).toBe(before.revision + 1);
});

test("the same canonical database restores its marks; a different database starts empty", async () => {
  const root = await mkdtemp(join(tmpdir(), "oi-marks-database-"));
  const saved = { data: process.env.XDG_DATA_HOME, db: process.env.OPENCODE_DB };
  try {
    process.env.XDG_DATA_HOME = root;
    const native = join(root, "opencode");
    await mkdir(native);
    await writeFile(join(native, "opencode.db"), "");
    await writeFile(join(native, "other.db"), "");
    await symlink(join(native, "opencode.db"), join(native, "alias.db"));
    delete process.env.OPENCODE_DB;
    const file = await marksDatabase("2.5.1");
    process.env.OPENCODE_DB = "alias.db";
    expect(await marksDatabase("2.5.1")).toBe(file);
    const first = openMarksStore(file);
    first.apply("session", { op: "pin.set", pinned: true });
    first.apply("session", { op: "pin.move", pinnedAt: 0.5 });
    first.apply("session", { op: "done.set", stay: 42 });
    const snapshot = first.snapshot();
    first.close();

    const restarted = openMarksStore(await marksDatabase("2.5.1"));
    expect(restarted.snapshot()).toEqual(snapshot);
    expect(restarted.apply("absent", { op: "pin.move", pinnedAt: 0 })).toBeUndefined();
    expect(restarted.snapshot()).toMatchObject({
      rows: [{ sessionID: "session", pinnedAt: 0.5, doneStay: 42 }],
    });
    restarted.close();

    process.env.OPENCODE_DB = join(native, "other.db");
    const other = openMarksStore(await marksDatabase("2.5.1"));
    expect(other.snapshot()).toEqual({ epoch: expect.any(String), revision: 0, rows: [] });
    expect(other.epoch).not.toBe(snapshot.epoch);
    other.close();
  } finally {
    if (saved.data === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = saved.data;
    if (saved.db === undefined) delete process.env.OPENCODE_DB;
    else process.env.OPENCODE_DB = saved.db;
    await rm(root, { recursive: true });
  }
});
