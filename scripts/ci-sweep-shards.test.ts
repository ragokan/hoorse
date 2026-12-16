import { describe, expect, test } from "bun:test";
import { aggregateShardOutputs, parseShardOutput, rbNshForVersion } from "./ci-sweep-shards";
import { shardHeadlessSweep, sweepHosts } from "./ci-local";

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
