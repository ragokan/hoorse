// Runs a Bun suite's first pass as shards on several Macs at once (docs/testing.md#plugin-e2e-on-several-hosts):
//
//   bun ../../scripts/ci-test-shards.ts --timings=<file> -- bun test <flags> <files> --reporter-outfile=<report>
//
// The command is the one the gate would run alone, in the directory it would run in. Shard 1 runs here; the
// others go to the Macs in HOORSE_SWEEP_HOSTS that have a free rb.sh slot right now, through rb.sh (their own
// mirror, slots and nice level). Bun's --shard splits the files by <file>, the checked-in timings: every host
// reads the same weights, so the shards never overlap or miss a file. Without a free host, without RB_SH or with
// HOORSE_CI_LOCAL_SWEEP=1 the command runs here, whole. A shard that never started on its host (rb.sh could not
// reach or set up the Mac) runs here instead; a shard that ran and failed is reported as it is.
//
// The merged JUnit report and a combined "Ran N tests across M files." line go where the command's own would,
// so the gate's retry of failed files (bunSuite) works as for a local run.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { privateHome } from "../packages/oc-plugin/test-utils/private-home";
import { loadDevicesEnv } from "./devices-env";
import { freeHosts, recordRemoteCpu, REMOTE_TIMEOUT, runShard, twinTree } from "./ci-sweep-shards";

/** Where a remote shard's report lives, relative to the step's directory. */
const TRAVEL = ".ci-remote";
const RAN = /^Ran (\d+) tests? across (\d+) files?\./gm;

/**
 * The test files of `command` (the `./` words) in `count` lists of about equal duration by `millis` (per-file
 * durations; a file it lacks counts as the median): the heaviest file first, each into the lightest list.
 */
export function splitFiles(
  command: readonly string[],
  millis: Readonly<Record<string, number>>,
  count: number,
) {
  const sorted = Object.values(millis).toSorted((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 1;
  const cost = (file: string) => millis[file.slice(2)] ?? median;
  const lists = Array.from({ length: count }, () => [] as string[]);
  const loads = lists.map(() => 0);
  const heaviest = command.filter((word) => word.startsWith("./"));
  heaviest.sort((x, y) => cost(y) - cost(x) || x.localeCompare(y));
  for (const file of heaviest) {
    const lightest = loads.indexOf(Math.min(...loads));
    lists[lightest]!.push(file);
    loads[lightest]! += cost(file);
  }
  return lists.map((list) => list.toSorted());
}

/**
 * `command` for one shard: its `files` in place of the test files, every host reading the same checked-in
 * `timings` (for the order only: nothing writes them) and each shard writing its own report.
 */
export function shardCommand(
  command: readonly string[],
  files: readonly string[],
  report: string,
  timings: string,
) {
  let listed = false;
  return command.flatMap((word) => {
    if (word === "--update-timings") return [];
    if (word.startsWith("--timings=")) return [`--timings=${timings}`];
    if (word.startsWith("--reporter-outfile=")) return [`--reporter-outfile=${report}`];
    if (!word.startsWith("./")) return [word];
    if (listed) return [];
    listed = true;
    return files;
  });
}

/** The shards' reports as one, and their counts as the line a single run would print; none when a shard printed no count. */
export function mergeShards(shards: readonly { text: string; xml: string }[]) {
  const counts = shards.map((shard) => [...shard.text.matchAll(RAN)].at(-1));
  const sum = (index: 1 | 2) =>
    counts.reduce((total, found) => total + Number(found?.[index] ?? 0), 0);
  return {
    xml: shards.map((shard) => shard.xml).join("\n"),
    summary: counts.every(Boolean) ? `Ran ${sum(1)} tests across ${sum(2)} files.` : undefined,
  };
}

const quote = (word: string) => `'${word.replaceAll("'", "'\\\\''")}'`;

/** The other host's side: a private home and the tested OpenCode, as ci-local gives oc-plugin's steps. */
function here(command: readonly string[], bunVersion: string) {
  if (process.versions.bun !== bunVersion) {
    console.error(
      `ci-test-shards: this host has Bun ${process.versions.bun}, the gate runs ${bunVersion}`,
    );
    return 255;
  }
  const tmp = mkdtempSync(join(tmpdir(), "hoorse-ci-shard."));
  try {
    const identity = {
      HOME: homedir(),
      USER: process.env.USER ?? "",
      LOGNAME: process.env.LOGNAME ?? "",
      LANG: "en_US.UTF-8",
      CI: "true",
      HOORSE_HEAVY_ADMITTED: "1",
      HOORSE_QUIET_TESTS: "1",
      HOORSE_HOME: join(tmp, "home"),
    };
    mkdirSync(identity.HOORSE_HOME, { recursive: true });
    const envFile = join(tmp, "opencode.env");
    const installed = Bun.spawnSync(
      [process.execPath, "../../test-utils/opencode-binary.ts", "--env-file", envFile],
      {
        env: { ...identity, PATH: process.env.PATH ?? "" },
        stdio: ["inherit", "inherit", "inherit"],
      },
    );
    if (installed.exitCode !== 0) return installed.exitCode ?? 1;
    const opencode = Object.fromEntries(
      [...readFileSync(envFile, "utf8").matchAll(/^(\w+)=(.*)$/gm)].map((match) => [
        match[1]!,
        match[2]!,
      ]),
    );
    const env = {
      ...identity,
      ...privateHome(join(tmp, "private"), process.execPath),
      ...opencode,
    };
    return (
      Bun.spawnSync([process.execPath, ...command.slice(1)], {
        env,
        stdio: ["inherit", "inherit", "inherit"],
      }).exitCode ?? 1
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const split = argv.indexOf("--");
  const [options, command] = [argv.slice(0, split), argv.slice(split + 1)];
  if (options[0] === "--here") process.exit(here(command, options[1]!.slice("--bun=".length)));
  const timings = options
    .find((option) => option.startsWith("--timings="))!
    .slice("--timings=".length);
  const report = command.find((word) => word.startsWith("--reporter-outfile="))!.split("=")[1]!;
  const alone = () =>
    Bun.spawnSync([process.execPath, ...command.slice(1)], {
      stdio: ["inherit", "inherit", "inherit"],
    }).exitCode ?? 1;

  // The step runs under oc-plugin's private home, where ssh and rb.sh find neither keys nor the owner's settings:
  // they get the real home, and the shard that runs here keeps the private one.
  const home = userInfo().homedir;
  const owner: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  loadDevicesEnv(owner, join(home, ".config/hoorse/devices.env"));
  const env = process.env;
  const [rb, local] = [owner.RB_SH ?? "", hostname().split(".")[0] ?? ""];
  const names = (owner.HOORSE_SWEEP_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean);
  const sharding = owner.HOORSE_CI_LOCAL_SWEEP !== "1" && existsSync(rb) && names.includes(local);
  const tree = resolve(import.meta.dirname, "..");
  const step = process.cwd().slice(tree.length);
  // rb.sh names a mirror, and counts a host busy, by the worktree it runs from: the sweep's shard holds "gate".
  const twin = sharding ? twinTree(tree, "gate-plugin") : undefined;
  const others = twin
    ? await freeHosts(
        names.filter((host) => host !== local),
        rb,
        owner,
        join(twin, step),
      )
    : [];
  if (!twin || !others.length) process.exit(alone());
  // This host's list first, then each other host's, balanced by the checked-in durations.
  const hosts = [local, ...others];
  const millis = existsSync(timings)
    ? (JSON.parse(readFileSync(timings, "utf8")).files as Record<string, number>)
    : {};
  const lists = splitFiles(command, millis, hosts.length);
  const count = hosts.length;
  const collect = async (proc: ReturnType<typeof Bun.spawn>) => {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    return { code, text: stdout + stderr };
  };
  // The gate's Bun, where the other host keeps its copy (the same cache); it checks the version.
  const pinned = dirname(process.execPath).replace(home, "$HOME");
  const results = await Promise.all(
    hosts.map(async (host, index) => {
      const shard = [index + 1, count] as const;
      const name = `shard-${shard[0]}.xml`;
      // Every shard's report ends up here, whichever host ran it.
      const xml = `${report}.${shard[0]}`;
      const localRun = async () => {
        const words = shardCommand(command, lists[index]!, xml, timings).slice(1);
        const proc = Bun.spawn([process.execPath, ...words], {
          env,
          stdout: "pipe",
          stderr: "pipe",
        });
        return collect(proc);
      };
      const remote = async () => {
        const words = shardCommand(command, lists[index]!, `${TRAVEL}/${name}`, timings);
        const line = [
          `export PATH="${pinned}:$PATH";`,
          `mkdir -p ${TRAVEL};`,
          `/usr/bin/time -p bun ../../scripts/ci-test-shards.ts --here --bun=${process.versions.bun} --`,
          words.map(quote).join(" "),
        ].join(" ");
        const dir = join(twin, step);
        mkdirSync(join(dir, TRAVEL), { recursive: true });
        const proc = Bun.spawn(
          [
            rb,
            "--host",
            host,
            "--timeout",
            REMOTE_TIMEOUT,
            "--pull",
            `${TRAVEL}/${name}`,
            "--",
            "sh",
            "-c",
            line,
          ],
          { cwd: dir, env: { ...owner, RB_NSH: "global" }, stdout: "pipe", stderr: "pipe" },
        );
        const done = await collect(proc);
        if (existsSync(join(dir, TRAVEL, name))) copyFileSync(join(dir, TRAVEL, name), xml);
        return done;
      };
      const started = performance.now();
      const done = await runShard(index === 0, remote, localRun);
      if (index > 0) recordRemoteCpu(host, done.text, owner);
      const seconds = Math.round((performance.now() - started) / 1000);
      return Object.assign({ host, shard, xml, seconds }, done);
    }),
  );
  const parts = results.map((result) => ({
    text: result.text,
    xml: existsSync(result.xml) ? readFileSync(result.xml, "utf8") : "",
  }));
  for (const [index, result] of results.entries()) {
    const ok = result.code === 0 ? "ok" : `FAILED (exit ${result.code})`;
    process.stdout.write(
      `==> shard ${result.shard[0]}/${count} on ${result.host}: ${ok} in ${result.seconds} s\n${parts[index]!.text}`,
    );
  }
  const merged = mergeShards(parts);
  writeFileSync(report, merged.xml);
  if (merged.summary) console.log(`\n${merged.summary}`);
  process.exit(results.find((result) => result.code !== 0)?.code ?? 0);
}
