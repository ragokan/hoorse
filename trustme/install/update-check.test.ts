// update.sh's checks: what check and rehearse say, and what stops an update before anything is restarted.
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NEXT, OLD, host, openCode, put, useHosts } from "./test/update-host";

useHosts();

describe.skipIf(process.platform !== "darwin")("update.sh", () => {
  test("a plugin that doesn't load, or a busy host, restarts nothing", () => {
    const plugin = host({ plugin: true });
    expect(plugin.update("go").code).toBe(3);
    const busy = host();
    put(join(busy.home, "busy"), "");
    expect(busy.update("go").code).toBe(3);
    for (const h of [plugin, busy]) {
      expect(h.head()).toBe(h.old);
      expect(h.now()).toEqual(OLD);
      expect(h.events()).toEqual([]);
      expect(existsSync(join(h.root, "backups", h.next.slice(0, 9)))).toBe(false);
    }
  });

  test("check and rehearse change nothing, and a commit can come in a bundle", () => {
    const h = host();
    const bundle = join(h.home, "new/next.bundle");
    h.git("branch", "release", h.next);
    h.git("bundle", "create", "-q", bundle, "release", `^${h.old}`);
    h.pack();
    h.git("branch", "-D", "release", "main");
    h.git("reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
    h.git("gc", "-q", "--prune=now");
    const files = readdirSync(h.root);
    expect(h.update("check").out).toContain("isn't in the checkout");
    expect(h.update("check", "--bundle", bundle).code).toBe(0);
    const rehearsed = h.update("rehearse", "--bundle", bundle);
    expect([rehearsed.code, rehearsed.out]).toEqual([0, expect.stringContaining("rehearsal OK")]);
    expect(h.head()).toBe(h.old);
    expect(h.now()).toEqual(OLD);
    expect(h.events()).toEqual([]);
    expect(readdirSync(h.root)).toEqual(files);
    expect(h.update("go", "--bundle", bundle).code).toBe(0);
    expect(h.now()).toEqual(NEXT);
  });

  test("a daemon signed by someone else, a changed checkout or a wrong option is refused", () => {
    const h = host();
    put(join(h.home, "new/daemon"), "unsigned", 0o755);
    h.pack();
    expect(h.update("go")).toEqual({ code: 3, out: expect.stringContaining("isn't signed") });
    const changed = host();
    cpSync(join(changed.home, "new/web"), join(changed.root, "hoorse/extra"), { recursive: true });
    expect(changed.update("go")).toEqual({
      code: 3,
      out: expect.stringContaining("local changes"),
    });
    expect(changed.update("go", "--force", "yes").code).toBe(2);
    expect(changed.update("rollback")).toEqual({
      code: 3,
      out: expect.stringContaining("no backup"),
    });
  });

  test("a host whose plist runs opencode-aot beside an old opencode keeps it, and rehearse says what go changes", () => {
    const h = host({ real: true });
    const aot = `${h.root}/opencode/bin/opencode-aot`;
    const checked = h.update("check");
    expect([checked.code, checked.out]).toEqual([
      0,
      expect.stringContaining(`OpenCode now: 2.7.0 (${aot}); after: 2.7.0 (${aot})`),
    ]);
    const rehearsed = h.update("rehearse");
    expect([rehearsed.code, rehearsed.out]).toEqual([0, expect.stringContaining("rehearsal OK")]);
    const level = 'EnvironmentVariables.OPENCODE_LOG_LEVEL: "DEBUG" → "WARN"';
    expect(rehearsed.out).toContain(`would change in ${h.agent}: ${level}`);
    expect(rehearsed.out).toContain("experimental.todo: false → true");
    // Only what was set by hand, and no path of the copy.
    expect(rehearsed.out.match(/would change/g)).toHaveLength(2);
    expect(rehearsed.out).not.toContain("hush-");
    expect(rehearsed.out.replace(/claude-launcher.*/g, "")).not.toContain("rehearse.");
    expect(h.program()).toBe(aot);

    const gone = h.update("go");
    expect([gone.code, gone.out]).toEqual([0, expect.stringContaining("RESULT: OK")]);
    expect(gone.out).toContain(`changed in ${h.agent}: ${level}`);
    expect(gone.out).not.toContain("hush-");
    expect(h.program()).toBe(aot);
  });

  test("an OpenCode older than the new commit's tested version stops check, rehearse and go", () => {
    const h = host();
    const aot = `${h.root}/opencode/bin/opencode-aot`;
    openCode(aot, "2.6.3");
    const files = readdirSync(h.root);
    for (const [mode, code] of [
      ["check", 1],
      ["rehearse", 3],
      ["go", 3],
    ] as const)
      expect(h.update(mode)).toEqual({
        code,
        out: expect.stringContaining(`OpenCode ${aot} is 2.6.3, and this commit needs 2.7.0`),
      });
    expect([h.head(), h.now(), h.events()]).toEqual([h.old, OLD, []]);
    expect(readdirSync(h.root).filter((name) => name !== "backups")).toEqual(files);
  });

  test("files of another build, or changed ones, are refused", () => {
    const other = host();
    put(join(other.home, "new/commit"), other.old);
    expect(other.update("check")).toEqual({
      code: 1,
      out: expect.stringContaining("doesn't name"),
    });
    const changed = host();
    put(join(changed.home, "new/web/sw.js"), "another");
    const extra = host();
    put(join(extra.home, "new/web/extra.js"), "extra");
    for (const h of [changed, extra])
      expect(h.update("go")).toEqual({ code: 3, out: expect.stringContaining("SHA256SUMS") });
    const bundled = host();
    const bundle = join(bundled.home, "new/old.bundle");
    bundled.git("branch", "-f", "main", "main~1");
    bundled.git("bundle", "create", "-q", bundle, "main");
    bundled.pack();
    expect(bundled.update("check", "--bundle", bundle).out).toContain("doesn't hold");
  });
});
