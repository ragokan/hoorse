import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { admit, availableGB, heavySlots, holdsLock, tryLock } from "./heavy-slots";

const roots: string[] = [];
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), "hoorse-heavy-"));
  roots.push(root);
  return root;
};
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Runs each test of a block with these variables (a CI job sets HOORSE_HEAVY_ADMITTED=1), then restores them. */
function withEnv(env: Record<string, string | undefined>) {
  const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  };
  beforeEach(() => apply(env));
  afterEach(() => apply(saved));
}

test("a killed holder's lock is free at once: the kernel drops it", async () => {
  const path = join(temp(), "a.lock");
  const holder = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { tryLock } = await import(${JSON.stringify(join(import.meta.dir, "heavy-slots.ts"))}); tryLock(${JSON.stringify(path)}); console.log("held"); await Bun.sleep(60000);`,
    ],
    { stdout: "pipe" },
  );
  const reader = holder.stdout.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("held");
  expect(tryLock(path)).toBeUndefined();
  expect(readFileSync(path, "utf8")).toContain(`pid ${holder.pid}`);
  holder.kill("SIGKILL");
  await holder.exited;
  const held = tryLock(path);
  expect(held).toBeDefined();
  held!.release();
});

describe("heavy admission", () => {
  withEnv({ HOORSE_HEAVY_ADMITTED: undefined, HOORSE_HEAVY_SLOTS: "1" });

  test("the default cache's first slot is the workers' lockf file; another cache has its own", () => {
    const root = temp();
    expect(heavySlots(join(homedir(), ".cache/hoorse"), {})).toEqual([
      join(homedir(), ".cache/hoorse-heavy.lock"),
      join(homedir(), ".cache/hoorse/locks/heavy/1.lock"),
      join(homedir(), ".cache/hoorse/locks/heavy/2.lock"),
    ]);
    expect(heavySlots(root, {})).toEqual([0, 1, 2].map((n) => join(root, `locks/heavy/${n}.lock`)));
    expect(heavySlots(root, { HOORSE_HEAVY_SLOTS: "0" })).toEqual([]);
  });

  // Six child processes (each starts Bun and imports the module): about 1 s on a quiet host, over 5 s
  // at a load of 50.
  test("a lock is held for a process when a lockf or an ancestor's tryLock() above it holds it", async () => {
    const path = join(temp(), "heavy.lock");
    const store = JSON.stringify(join(import.meta.dir, "heavy-slots.ts"));
    const bun = [
      process.execPath,
      "-e",
      `const { holdsLock } = await import(${store}); console.log(holdsLock(${JSON.stringify(path)}));`,
    ];
    const child = async (argv: string[]) => {
      const run = Bun.spawn(argv, { stdout: "pipe", stderr: "inherit" });
      expect(await run.exited).toBe(0);
      return (await new Response(run.stdout).text()).trim();
    };
    expect(holdsLock(path)).toBe(false);
    expect(await child(bun)).toBe("false");
    expect(await child(["lockf", "-k", path, ...bun])).toBe("true");
    // This test is the child's parent: its tryLock() holds the lock for the child.
    const held = tryLock(path)!;
    try {
      expect(await child(bun)).toBe("true");
    } finally {
      held.release();
    }
    expect(await child(bun)).toBe("false");
    // A line naming an ancestor counts only while the lock is taken: its holder may have died.
    writeFileSync(path, `pid ${process.pid} in ~ since 2026-01-01T00:00:00.000Z`);
    expect(await child(bun)).toBe("false");
  }, 60_000);

  test("a second process waits for the slot; the holder's children are not admitted again", async () => {
    const root = temp();
    const held = await admit("first", { root, memory: false, log: () => {} });
    expect(process.env.HOORSE_HEAVY_ADMITTED).toBe("1");
    const nested = await admit("nested", { root, memory: false, log: () => {} });
    nested.release();
    const script = `const { admit } = await import(${JSON.stringify(join(import.meta.dir, "heavy-slots.ts"))});
await admit("second", { root: ${JSON.stringify(root)}, memory: false, pollMs: 50 }); console.log("admitted");`;
    const env = { ...process.env, HOORSE_HEAVY_ADMITTED: undefined };
    const second = Bun.spawn([process.execPath, "-e", script], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    await Bun.sleep(600);
    expect(second.exitCode).toBeNull();
    held.release();
    expect(process.env.HOORSE_HEAVY_ADMITTED).toBeUndefined();
    expect(await second.exited).toBe(0);
    expect(await new Response(second.stdout).text()).toBe("admitted\n");
    const said = await new Response(second.stderr).text();
    expect(said).toContain("second waits for one of 1 heavy slots (pid ");
    expect(said).toContain("HOORSE_HEAVY_SLOTS=0 skips");
  });

  test("a wait has an end: past the longest wait the command runs without a slot (review 4)", async () => {
    const root = temp();
    const held = tryLock(heavySlots(root)[0]!)!;
    const lines: string[] = [];
    try {
      const start = Date.now();
      const late = await admit("late", {
        root,
        memory: false,
        pollMs: 20,
        maxWaitMs: 200,
        log: (line) => lines.push(line),
      });
      late.release();
      expect(Date.now() - start).toBeGreaterThanOrEqual(200);
      expect(process.env.HOORSE_HEAVY_ADMITTED).toBeUndefined();
    } finally {
      held.release();
    }
    expect(lines.at(-1)).toContain("late runs without a heavy slot after waiting");
  });

  test("a released slot names no holder, and a dead holder's line reads as a lockf (review 4)", async () => {
    const root = temp();
    const slot = heavySlots(root)[0]!;
    tryLock(slot)!.release();
    expect(readFileSync(slot, "utf8")).toBe("");
    // A lockf holds the slot, and a holder killed before it could clear its line left that line.
    const lockf = Bun.spawn(["lockf", "-k", slot, "sleep", "5"], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    const lines: string[] = [];
    try {
      for (let probe = tryLock(slot), i = 0; probe && i < 100; probe = tryLock(slot), i++) {
        probe.release();
        await Bun.sleep(20);
      }
      writeFileSync(slot, "pid 999999 in ~ since 2026-01-01T00:00:00.000Z");
      await admit("next", {
        root,
        memory: false,
        pollMs: 20,
        log: (line) => lines.push(line),
        cancelled: () => lines.length > 0,
      }).catch(() => undefined);
    } finally {
      lockf.kill("SIGKILL");
    }
    expect(lines[0]).toContain("(a lockf)");
  });
});

describe("the memory probe", () => {
  test("without vm_stat it reads as no limit, never an error (review 4)", async () => {
    expect(availableGB()).toBeGreaterThan(0);
    // Bun finds executables on the PATH the process started with.
    const script = `const { availableGB } = await import(${JSON.stringify(join(import.meta.dir, "heavy-slots.ts"))});
console.log(availableGB());`;
    const probe = Bun.spawn([process.execPath, "-e", script], {
      env: { PATH: "/nonexistent", HOME: process.env.HOME },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await probe.exited).toBe(0);
    expect((await new Response(probe.stdout).text()).trim()).toBe("Infinity");
  });
});
