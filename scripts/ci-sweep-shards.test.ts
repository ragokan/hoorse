import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  aggregateShardOutputs,
  dealShards,
  freeHosts,
  parseShardOutput,
  rbNshForVersion,
  runShard,
  shardCaps,
  timedCpu,
  twinTree,
} from "./ci-sweep-shards";
import { cpuTotals, remoteCpu, shardHeadlessSweep, sweepHosts } from "./ci-local";

describe("three-host sweep shards", () => {
  test("parses cached lines and the summary of one shard", () => {
    const parsed = parseShardOutput(
      [
        "cached: src/a.test.ts green at 673b4fc13d 2026-12-15T00:00:00.000Z",
        "cached: src/b.test.ts green at unknown 2026-12-15T00:00:01.000Z",
        "✓ 2 tests: 2 passed, 0 failed (0.1s)",
        "test-headless: 3 files (1 run, 2 cached); failed: src/c.test.ts",
      ].join("\n"),
    );
    expect(parsed.cached).toEqual([
      { file: "src/a.test.ts", sha: "673b4fc13d", at: "2026-12-15T00:00:00.000Z" },
      { file: "src/b.test.ts", sha: "unknown", at: "2026-12-15T00:00:01.000Z" },
    ]);
    expect(parsed.summary).toEqual({ files: 3, ran: 1, cached: 2, failed: ["src/c.test.ts"] });
  });

  test("aggregates shard reports", () => {
    const report = aggregateShardOutputs([
      "cached: a.test.ts green at sha1 at1\ntest-headless: 2 files (1 run, 1 cached)\n",
      "cached: b.test.ts green at sha2 at2\ntest-headless: 3 files (2 run, 1 cached); failed: c.test.ts d.test.ts\n",
    ]);
    expect(report).toEqual({
      files: 5,
      ran: 3,
      cached: [
        { file: "a.test.ts", sha: "sha1", at: "at1" },
        { file: "b.test.ts", sha: "sha2", at: "at2" },
      ],
      failed: ["c.test.ts", "d.test.ts"],
      infraRetries: [],
      uncacheable: [],
    });
  });

  test("derives the side-by-side NSH name from nightly and release versions", () => {
    expect(rbNshForVersion("nsh 0.9.0 (ec27ee3 nightly 2026-12-14)")).toBe("nightly-ec27ee3");
    expect(rbNshForVersion("nsh 0.10.0 (138a434)")).toBe("nightly-138a434");
    expect(rbNshForVersion("nsh unknown")).toBeUndefined();
  });

  test("only the Macs rb.sh would give a slot to now take a shard (asleep, on battery, loaded or full say no)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hoorse-rb-"));
    try {
      const rb = join(dir, "rb.sh");
      // rb.sh --host <host> -- true, with RB_PLAN=2: one line per candidate; an unreachable host prints none.
      writeFileSync(
        rb,
        '#!/bin/sh\n[ "$RB_PLAN" = 2 ] || exit 9\ncase "$2" in busy) echo "$2 ok=0 slot=- warm=0";; down) ;; *) echo "$2 ok=1 slot=3 warm=1";; esac\n',
      );
      chmodSync(rb, 0o755);
      expect(await freeHosts(["free", "busy", "down", "free2"], rb, {}, dir)).toEqual([
        "free",
        "free2",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a remote shard that never started starts again, then runs here; a failed sweep is not rerun", async () => {
    const out = (code: number, text: string) => async () => ({ code, text });
    const sequence = (...codes: number[]) => {
      const calls: number[] = [];
      return {
        calls,
        run: async () => {
          const code = codes[calls.length] ?? 0;
          calls.push(code);
          return { code, text: `remote ${code}\n` };
        },
      };
    };
    // rsync met a file that vanished (23): one more start, which runs the sweep.
    const raced = sequence(23, 0);
    expect(await runShard(false, raced.run, out(0, "here\n"))).toEqual({
      code: 0,
      text: "remote 23\nremote 0\n",
    });
    expect(raced.calls).toEqual([23, 0]);
    // Twice unreachable: the files are swept here.
    const away = sequence(255, 255);
    expect(await runShard(false, away.run, out(0, "here\n"))).toEqual({
      code: 0,
      text: "remote 255\nremote 255\nhere\n",
    });
    // A host that fell asleep meanwhile (free says no): no second start, which rb.sh would wait on; the files are swept
    // here and the host is marked lost.
    const asleep = sequence(255, 0);
    expect(await runShard(false, asleep.run, out(0, "here\n"), async () => false)).toEqual({
      code: 0,
      text: "remote 255\nhere\n",
      lost: true,
    });
    expect(asleep.calls).toEqual([255]);
    // A sweep that ran and failed (1) is reported as it is, once.
    const failed = sequence(1);
    expect((await runShard(false, failed.run, out(0, "here\n"))).code).toBe(1);
    expect(failed.calls).toEqual([1]);
    // The local shard is never retried or sent anywhere.
    const never = sequence(0);
    expect(await runShard(true, never.run, out(7, "here\n"))).toEqual({ code: 7, text: "here\n" });
    expect(never.calls).toEqual([]);
  });

  test("shards go to the hosts as they free up: a faster host runs more of them, none two at once", async () => {
    const delay = { fast: 5, slow: 40 };
    const running = { fast: 0, slow: 0 };
    let overlap = 0;
    const results = await dealShards(["slow", "fast"], 8, async (host, index) => {
      const name = host as keyof typeof delay;
      overlap = Math.max(overlap, ++running[name]);
      await Bun.sleep(delay[name]);
      running[name]--;
      return { host, index };
    });
    // Every shard once, and the faster host took more of them.
    expect(results.map((result) => result.index).toSorted((x, y) => x - y)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(results.filter(({ host }) => host === "fast").length).toBeGreaterThan(
      results.filter(({ host }) => host === "slow").length,
    );
    expect(overlap).toBe(1);
  });

  test("a capped host is dealt no more than its cap while another host can take the shards", async () => {
    expect(shardCaps("alpha=2, other=x,=3,idle=0")).toEqual({ alpha: 2, idle: 0 });
    expect(shardCaps(undefined)).toEqual({});
    // The capped host is the fastest, so without the cap it would take most of them.
    const delay = { busy: 40, quick: 2 };
    const deal = (caps: Record<string, number>, hosts = ["busy", "quick"]) =>
      dealShards(
        hosts,
        10,
        async (host, index) => {
          await Bun.sleep(delay[host as keyof typeof delay]);
          return { host, index, lost: false };
        },
        (result) => result.lost,
        caps,
      );
    const count = (results: { host: string }[], host: string) =>
      results.filter((result) => result.host === host).length;
    expect(count(await deal({}), "quick")).toBeGreaterThan(5);
    const capped = await deal({ quick: 2 });
    expect(count(capped, "quick")).toBe(2);
    expect(capped.map((result) => result.index).toSorted((x, y) => x - y)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    // With no other host left, the cap gives way: a capped host alone, or one whose others went away, finishes.
    expect(count(await deal({ quick: 2 }, ["quick"]), "quick")).toBe(10);
    const lostBusy = await dealShards(
      ["busy", "quick"],
      6,
      async (host, index) => ({ host, index, lost: host === "busy" }),
      (result) => result.lost,
      { quick: 1 },
    );
    expect(lostBusy.map((result) => result.index).toSorted((x, y) => x - y)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
  });

  test("a remote shard's CPU is what its time -p report says, and the gate adds it per host", () => {
    const text = "sweep output\nreal 61.20\nuser 190.50\nsys 23.25\n";
    expect(timedCpu(text)).toBe(213.75);
    // The last report counts, and no report is no number.
    expect(timedCpu(`real 1.00\nuser 2.00\nsys 3.00\n${text}`)).toBe(213.75);
    expect(timedCpu("sweep output only\n")).toBeUndefined();
    expect(remoteCpu("alpha 100.5\nbeta 40\nalpha 20\n")).toEqual({
      alpha: 120.5,
      beta: 40,
    });
    const rows = [
      {
        name: "app",
        status: "pass" as const,
        notes: "",
        cpu: 150,
        remote: { alpha: 300, beta: 200 },
      },
      { name: "harness", status: "pass" as const, notes: "", cpu: 50 },
    ];
    expect(cpuTotals(rows)).toBe("cpu-seconds: this Mac 200 · alpha 300 · beta 200 · total 700");
  });

  test("a host that was lost is dealt no more shards", async () => {
    const dealtTo: Record<string, number[]> = { gone: [], up: [] };
    const results = await dealShards(
      ["gone", "up"],
      6,
      async (host, index) => {
        dealtTo[host]!.push(index);
        await Bun.sleep(host === "gone" ? 1 : 5);
        return { host, index, lost: host === "gone" };
      },
      (result) => result.lost,
    );
    expect(dealtTo.gone).toHaveLength(1);
    expect(results.map((result) => result.index).toSorted((x, y) => x - y)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
  });

  test("the twin of the gate tree keeps the commit's files while jobs write in the tree itself", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "twin-tree-")));
    try {
      const git = (cwd: string, ...args: string[]) =>
        spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
          cwd,
          stdio: "ignore",
        });
      mkdirSync(join(root, "main"));
      git(join(root, "main"), "init", "-q");
      writeFileSync(join(root, "main", "nsh.json"), "Hoorse\n");
      git(join(root, "main"), "add", ".");
      git(join(root, "main"), "commit", "-q", "-m", "one");
      git(join(root, "main"), "worktree", "add", "--detach", "-q", join(root, "gate"));
      const twin = twinTree(join(root, "gate"), "gate-sweep");
      expect(twin).toBe(join(root, "gate-sweep"));
      // Jobs write in the gate tree (here, a manifest rewritten) while a shard mirrors; the twin is what rb.sh mirrors.
      writeFileSync(join(root, "gate", "nsh.json"), "Trustme\n");
      expect(readFileSync(join(twin!, "nsh.json"), "utf8")).toBe("Hoorse\n");
      // A second call finds the twin and a different name makes a different one.
      expect(twinTree(join(root, "gate"), "gate-sweep")).toBe(twin);
      expect(twinTree(join(root, "gate"), "gate-plugin")).toBe(join(root, "gate-plugin"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("hosts and opt-outs", () => {
    expect(sweepHosts({})).toEqual([]);
    expect(sweepHosts({ HOORSE_SWEEP_HOSTS: "laptop, studio" })).toEqual(["laptop", "studio"]);
    expect(shardHeadlessSweep(process.cwd(), { HOORSE_CI_LOCAL_SWEEP: "1" })).toBe(false);
    expect(shardHeadlessSweep(process.cwd(), { HOORSE_SWEEP_SHARDS: "1" })).toBe(false);
    // No RB_SH: one local sweep, whatever the hosts list says.
    expect(
      shardHeadlessSweep(process.cwd(), { HOORSE_SWEEP_HOSTS: "studio,buildbox,laptop" }),
    ).toBe(false);
    const tree = process.cwd();
    // No rb.sh in the tree under test unless the host has it; the helper must never throw.
    expect(
      typeof shardHeadlessSweep(tree, {
        RB_SH: "/nonexistent/rb.sh",
        HOORSE_SWEEP_HOSTS: "studio",
      }),
    ).toBe("boolean");
  });
});
