import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { bunRetry } from "./ci-local";
import { mergeShards, shardCommand, splitFiles } from "./ci-test-shards";
import { junitFiles } from "./test-reports";

const suite = (file: string, failures = 0) =>
  `<testsuite name="${file}" file="${file}" tests="1" failures="${failures}" skipped="0" time="0">`;

describe("splitFiles", () => {
  const command = [
    "bun",
    "test",
    "--parallel=6",
    "./a.test.ts",
    "./b.test.ts",
    "./c.test.ts",
    "./d.test.ts",
    "./new.test.ts",
  ];

  test("every file in exactly one list, the heavy ones apart, about equal in duration", () => {
    const millis = { "a.test.ts": 90, "b.test.ts": 60, "c.test.ts": 30, "d.test.ts": 30 };
    const [one, two] = splitFiles(command, millis, 2);
    expect([...one!, ...two!].sort()).toEqual([
      "./a.test.ts",
      "./b.test.ts",
      "./c.test.ts",
      "./d.test.ts",
      "./new.test.ts",
    ]);
    // The unknown file counts as the median (60): 90 + 30 against 60 + 60 + 30.
    const load = (list: string[]) =>
      list.reduce((sum, file) => sum + (millis[file.slice(2) as keyof typeof millis] ?? 60), 0);
    expect([load(one!), load(two!)].sort()).toEqual([120, 150]);
    expect(one).not.toContain("./b.test.ts");
  });

  test("the lists are the same for the same input, each in file order", () => {
    const first = splitFiles(command, {}, 2);
    expect(splitFiles(command, {}, 2)).toEqual(first);
    for (const list of first) expect(list).toEqual(list.toSorted());
  });
});

describe("shardCommand", () => {
  test("a shard's files, the same checked-in timings for the order, its own report, no timings written", () => {
    const command = [
      "bun",
      "test",
      "--timings=/state/timings/plugin-e2e.json",
      "--update-timings",
      "--parallel=6",
      "./a.test.ts",
      "./b.test.ts",
      "--reporter=junit",
      "--reporter-outfile=/tmp/job.xml",
    ];
    expect(
      shardCommand(command, ["./b.test.ts"], ".ci-remote/shard-2.xml", "ci-timings/plugin.json"),
    ).toEqual([
      "bun",
      "test",
      "--timings=ci-timings/plugin.json",
      "--parallel=6",
      "./b.test.ts",
      "--reporter=junit",
      "--reporter-outfile=.ci-remote/shard-2.xml",
    ]);
  });

  test("shards run every file once, each reporting its own", () => {
    const dir = mkdtempSync(join(tmpdir(), "hoorse-shards-"));
    try {
      const files = ["a", "b", "c", "d", "e"].map((name) => {
        writeFileSync(
          join(dir, `${name}.test.ts`),
          `import {test} from "bun:test"; test("${name}", () => {});\n`,
        );
        return `./${name}.test.ts`;
      });
      const command = ["bun", "test", ...files, "--reporter=junit", "--reporter-outfile=x"];
      const ran = splitFiles(command, {}, 2).map((list, index) => {
        const report = join(dir, `${index}.xml`);
        const words = shardCommand(command, list, report, "timings.json").slice(1);
        const run = Bun.spawnSync([process.execPath, ...words], {
          cwd: dir,
          stdout: "ignore",
          stderr: "ignore",
        });
        expect(run.exitCode).toBe(0);
        return junitFiles(readFileSync(report, "utf8")).sort();
      });
      expect(ran[0]!.length).toBeGreaterThan(0);
      expect(ran[1]!.length).toBeGreaterThan(0);
      expect([...ran[0]!, ...ran[1]!].sort()).toEqual(files.map((file) => file.slice(2)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("mergeShards", () => {
  test("one report, one count, and the gate's retry names a failure from either shard", () => {
    const shards = [
      {
        text: "Ran 3 tests across 2 files. [1.2s]\n",
        xml: `<testsuites>\n${suite("src/a.test.ts")}\n${suite("src/b.test.ts")}\n</testsuites>`,
      },
      {
        text: "Ran 2 tests across 1 file. [2.0s]\n",
        xml: `<testsuites>\n${suite("src/c.test.ts", 1)}\n</testsuites>`,
      },
    ];
    const merged = mergeShards(shards);
    expect(merged.summary).toBe("Ran 5 tests across 3 files.");
    expect(junitFiles(merged.xml)).toEqual(["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]);
    const log = `${shards.map((shard) => shard.text).join("")}\n${merged.summary}\n`;
    expect(bunRetry(merged.xml, log)).toEqual(["src/c.test.ts"]);
  });

  test("a shard that printed no count leaves no total, so the gate reruns the whole step", () => {
    const merged = mergeShards([
      { text: "Ran 1 test across 1 file.\n", xml: suite("src/a.test.ts") },
      { text: "the worker crashed\n", xml: "" },
    ]);
    expect(merged.summary).toBeUndefined();
  });
});

describe("the command, without another Mac to share it", () => {
  const run = (env: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "hoorse-alone-"));
    try {
      writeFileSync(
        join(dir, "a.test.ts"),
        'import {test} from "bun:test"; test("a", () => {});\n',
      );
      const report = join(dir, "report.xml");
      const result = Bun.spawnSync(
        [
          process.execPath,
          join(import.meta.dirname, "ci-test-shards.ts"),
          "--timings=timings.json",
          "--",
          "bun",
          "test",
          "./a.test.ts",
          "--reporter=junit",
          `--reporter-outfile=${report}`,
        ],
        {
          cwd: dir,
          env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      let xml = "";
      try {
        xml = readFileSync(report, "utf8");
      } catch {}
      return { code: result.exitCode, files: junitFiles(xml) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("runs whole, here, when rb.sh is absent, or when the owner asks for one Mac", () => {
    // The owner's devices.env fills in what the environment leaves unset, so both are set.
    const hosts = hostname().split(".")[0]!;
    expect(run({ RB_SH: "/nonexistent/rb.sh", HOORSE_SWEEP_HOSTS: hosts })).toEqual({
      code: 0,
      files: ["a.test.ts"],
    });
    expect(
      run({ RB_SH: process.execPath, HOORSE_SWEEP_HOSTS: hosts, HOORSE_CI_LOCAL_SWEEP: "1" }),
    ).toEqual({
      code: 0,
      files: ["a.test.ts"],
    });
  });
});
