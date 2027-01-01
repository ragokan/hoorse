// update.sh against interruptions: a dropped connection, a closed terminal, Ctrl-C, and a second run meanwhile.
import { describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { run } from "./lib";
import { NEXT, OLD, host, put, until, useHosts } from "./test/update-host";

useHosts();

describe.skipIf(process.platform !== "darwin")("update.sh", () => {
  test("a dropped connection doesn't stop go, and an interruption goes back by itself", async () => {
    for (const signal of ["SIGHUP", "SIGTERM"] as const) {
      const h = host();
      put(join(h.home, "hold-bootstrap"), "");
      const { exited, kill, closeOutput } = h.start("go");
      await until(() => h.events().includes("config"));
      if (signal === "SIGHUP") closeOutput();
      kill(signal);
      rmSync(join(h.home, "hold-bootstrap"));
      expect(await exited).toBe(signal === "SIGHUP" ? 0 : 1);
      expect(h.now()).toEqual(signal === "SIGHUP" ? NEXT : OLD);
      expect(h.head()).toBe(signal === "SIGHUP" ? h.next : h.old);
      expect(h.events().at(-1)).toContain("start:");
      expect(h.log()).toContain(signal === "SIGHUP" ? "RESULT: OK" : "ROLLED BACK");
    }
    // Before anything was restarted, an interruption leaves the host as it was.
    const early = host();
    put(join(early.home, "hold-install"), "");
    const { exited, kill } = early.start("go");
    await until(() => existsSync(join(early.home, "installing")));
    kill("SIGTERM");
    rmSync(join(early.home, "hold-install"));
    expect(await exited).toBe(3);
    expect([early.head(), early.now(), early.events()]).toEqual([early.old, OLD, []]);
  });

  test("Ctrl-C in a real terminal can't break a rollback", async () => {
    const back = host();
    expect(back.update("go").code).toBe(0);
    put(join(back.home, "hold-load"), "");
    const undoing = back.startInTerminal("rollback");
    // Both plugins' checks on the way back, and the last one before OpenCode starts.
    for (let load = 1; load <= 3; load++) {
      await until(() => existsSync(join(back.home, `loading-${load + 2}`)));
      undoing.type("\x03");
      await Bun.sleep(200);
      put(join(back.home, `loaded-${load + 2}`), "");
    }
    expect([await undoing.exited, undoing.printed()]).toEqual([
      0,
      expect.stringContaining("ROLLED BACK"),
    ]);
    expect(back.now()).toEqual(OLD);
  });

  test("Ctrl-C while the launcher is built goes back and ends", async () => {
    const launcher = host();
    put(join(launcher.home, "hold-launcher"), "");
    const going = launcher.startInTerminal("go");
    await until(() => launcher.events().includes("launcher, with OpenCode running"));
    going.type("\x03");
    await Bun.sleep(200);
    rmSync(join(launcher.home, "hold-launcher"));
    expect(await going.exited).toBe(3);
    expect(going.printed()).toContain("interrupted; nothing was restarted");
    expect([launcher.head(), launcher.now()]).toEqual([launcher.old, OLD]);
  });

  test("while one runs unseen, nothing else starts; one that was killed blocks nothing", async () => {
    const h = host();
    const running = {
      code: 3,
      out: expect.stringContaining("an update is still running, see the log"),
    };
    const all = () => ["check", "rehearse", "go", "rollback"].map((mode) => h.update(mode));
    put(join(h.home, "hold-install"), "");
    const going = h.startInTerminal("go");
    await until(() => existsSync(join(h.home, "installing")));
    going.close();
    await Bun.sleep(200);
    const log = h.log();
    expect(all()).toEqual([running, running, running, running]);
    expect(h.update("go").out).toContain(join(h.root, "backups", `${h.next.slice(0, 9)}.log`));
    expect(h.log()).toBe(log);
    rmSync(join(h.home, "hold-install"));
    await until(() => h.log().includes("RESULT: OK"));
    expect(h.now()).toEqual(NEXT);

    // A rollback holds it too, until its worker is killed.
    put(join(h.home, "hold-install"), "");
    rmSync(join(h.home, "installing"));
    const back = h.start("rollback");
    await until(() => existsSync(join(h.home, "installing")));
    expect(all()).toEqual([running, running, running, running]);
    const worker = run(["pgrep", "-P", String(back.pid)]).stdout.trim();
    process.kill(Number(worker), "SIGKILL");
    await back.exited;
    expect(h.update("check").out).not.toContain("still running");
    rmSync(join(h.home, "hold-install"));
    const again = h.update("rollback");
    expect([again.code, again.out]).toEqual([0, expect.stringContaining("ROLLED BACK")]);
    expect([h.head(), h.now()]).toEqual([h.old, OLD]);
  });

  test("closing the terminal stops nothing", async () => {
    const closed = host();
    put(join(closed.home, "hold-install"), "");
    const alone = closed.startInTerminal("go");
    await until(() => existsSync(join(closed.home, "installing")));
    alone.close();
    await Bun.sleep(200);
    rmSync(join(closed.home, "hold-install"));
    await until(() => closed.log().includes("RESULT:"));
    expect(closed.log()).toContain("RESULT: OK");
    expect(closed.now()).toEqual(NEXT);
  });
});
