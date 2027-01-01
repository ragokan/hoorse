// update.sh go and rollback: what moves, what comes back by itself, and what a failed step leaves.
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NEXT, OLD, host, openCode, put, useHosts } from "./test/update-host";

useHosts();

describe.skipIf(process.platform !== "darwin")("update.sh", () => {
  test("go moves everything, with OpenCode stopped while its config changes, and rollback brings it all back", () => {
    const h = host();
    const gone = h.update("go");
    expect([gone.code, gone.out]).toEqual([0, expect.stringContaining("RESULT: OK")]);
    expect(h.head()).toBe(h.next);
    expect(h.now()).toEqual(NEXT);
    expect(h.events()).toEqual([
      "launcher, with OpenCode running",
      "config",
      "start: checkout next, config next",
    ]);

    const back = h.update("rollback");
    expect([back.code, back.out]).toEqual([0, expect.stringContaining("ROLLED BACK")]);
    expect(h.head()).toBe(h.old);
    expect(h.now()).toEqual(OLD);
    expect(h.events().at(-1)).toBe("start: checkout old, config old");
  });

  test("a bootstrap or a daemon that fails goes back by itself, config and plugin together", () => {
    const failing = host({ config: true });
    const daemon = host();
    put(join(daemon.home, "new/daemon"), "broken daemon", 0o755);
    daemon.pack();
    for (const h of [failing, daemon]) {
      const result = h.update("go");
      expect([result.code, result.out]).toEqual([1, expect.stringContaining("ROLLED BACK")]);
      expect(h.head()).toBe(h.old);
      expect(h.now()).toEqual(OLD);
      expect(h.events().at(-1)).toBe("start: checkout old, config old");
    }
  });

  test("a rollback whose install fails still starts OpenCode and the old daemon, and says so", () => {
    const h = host();
    expect(h.update("go").code).toBe(0);
    put(join(h.home, "no-install"), "");
    const back = h.update("rollback");
    expect([back.code, back.out]).toEqual([1, expect.stringContaining("bun install failed")]);
    expect(back.out).toContain("ROLLBACK FAILED in part");
    expect(back.out).toContain("OpenCode up");
    expect(h.now()).toEqual(OLD);
    expect(h.events().at(-1)).toBe("start: checkout old, config old");
  });

  test("when the old checkout doesn't come back either, go names the backup and fails", () => {
    const h = host();
    put(join(h.home, "no-install"), "");
    const gone = h.update("go");
    const backup = join(h.root, "backups", h.next.slice(0, 9));
    expect([gone.code, gone.out]).toEqual([
      1,
      expect.stringContaining(`what was there is in ${backup}`),
    ]);
    expect(gone.out).toContain("the old checkout didn't come back");
    expect(existsSync(join(backup, "complete"))).toBe(true);
    expect(h.events()).toEqual([]);
  });

  test("a backup that was cut off blocks nothing", () => {
    const h = host();
    put(join(h.root, "backups", h.next.slice(0, 9), "commit"), h.old);
    expect(h.update("rollback").code).toBe(3);
    expect(h.update("go").code).toBe(0);
    expect(h.now()).toEqual(NEXT);
    expect(h.update("go")).toEqual({ code: 3, out: expect.stringContaining("tried before") });
  });

  test("an update that starts another OpenCode than check named goes back by itself", () => {
    const h = host({ moves: true });
    const gone = h.update("go");
    expect([gone.code, gone.out]).toEqual([
      1,
      expect.stringContaining("the wrong OpenCode runs: 2.6.3"),
    ]);
    expect(gone.out).toContain("ROLLED BACK");
    expect([h.head(), h.now(), h.program()]).toEqual([
      h.old,
      OLD,
      `${h.root}/opencode/bin/opencode-aot`,
    ]);
    // The right version from another binary is wrong too: launchd may have kept the old job.
    const other = host();
    put(join(other.home, "starts"), join(other.home, "elsewhere"));
    openCode(join(other.home, "elsewhere"), "2.7.0");
    expect(other.update("go")).toEqual({
      code: 1,
      out: expect.stringContaining(`the wrong OpenCode runs: 2.7.0 (${other.home}/elsewhere)`),
    });
  });
});
