// Runs the headless sweep in parallel shards across the Macs in HOORSE_SWEEP_HOSTS (docs/testing.md#ci): one shard per host,
// balanced by packages/app/scripts/test-headless-times.json via HOORSE_SWEEP_SHARD=i/n. The local host runs its
// shard in this gate tree; the other hosts get theirs through rb.sh (so they use their own slots, mirrors, shared
// cargo target and result cache). Without RB_SH, or with this host off HOORSE_SWEEP_HOSTS, one local sweep.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { loadDevicesEnv } from "./devices-env";

export interface SweepShard {
  file: string;
  sha: string;
  at: string;
}
export interface SweepReport {
  files: number;
  ran: number;
  cached: SweepShard[];
  failed: string[];
  infraRetries: string[];
  uncacheable: string[];
}

export function parseShardOutput(text: string) {
  const cached = [...text.matchAll(/^cached: (\S+) green at (\S+) (\S+)$/gm)].map((match) => ({
    file: match[1]!,
    sha: match[2]!,
    at: match[3]!,
  }));
  const summary =
    /^test-headless: (\d+) files \((\d+) run, (\d+) cached\)(?:; failed: (.*))?$/m.exec(text);
  return {
    cached,
    summary: summary
      ? {
          files: Number(summary[1]),
          ran: Number(summary[2]),
          cached: Number(summary[3]),
          failed: summary[4] ? summary[4].split(" ").filter(Boolean) : [],
        }
      : null,
  };
}

export function aggregateShardOutputs(texts: readonly string[]): SweepReport {
  const report: SweepReport = {
    files: 0,
    ran: 0,
    cached: [],
    failed: [],
    infraRetries: [],
    uncacheable: [],
  };
  for (const text of texts) {
    const parsed = parseShardOutput(text);
    report.cached.push(...parsed.cached);
    if (parsed.summary) {
      report.files += parsed.summary.files;
      report.ran += parsed.summary.ran;
      for (const file of parsed.summary.failed)
        if (!report.failed.includes(file)) report.failed.push(file);
    }
  }
  return report;
}

function pinnedPath(env: NodeJS.ProcessEnv) {
  return (env.PATH ?? "")
    .split(":")
    .filter((dir) => /\/tools\/(?:bun-|node-)/.test(dir))
    .map((dir) => dir.replace(homedir(), "$HOME"))
    .join(":");
}

/** The side-by-side install name for a `nsh --version` line: `nightly-<commit>` for nightly and release builds alike. */
export function rbNshForVersion(text: string) {
  const commit = /\(([0-9a-f]{7,})(?=[\s)])\)?/.exec(text)?.[1];
  return commit ? `nightly-${commit}` : undefined;
}

function nightlyEnv(env: NodeJS.ProcessEnv) {
  if (env.RB_NSH) return env.RB_NSH;
  const version = Bun.spawnSync(["nsh", "--version"], { env, stdout: "pipe", stderr: "ignore" });
  const text = version.exitCode === 0 ? version.stdout.toString() : "";
  return rbNshForVersion(text);
}

/**
 * The Macs, among `hosts`, that rb.sh would give a slot to now: a Mac that is asleep or away, on battery below 50%, over its
 * load limit or out of slots says no (rb.sh's own plan, RB_PLAN=2), where a shard would otherwise wait for it, and the gate with it.
 */
export async function freeHosts(
  hosts: readonly string[],
  rb: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  const free = await Promise.all(
    hosts.map(async (host) => {
      const plan = Bun.spawn([rb, "--host", host, "--", "true"], {
        cwd,
        env: { ...env, RB_PLAN: "2", RB_NSH: "global" },
        stdout: "pipe",
        stderr: "ignore",
      });
      const text = await new Response(plan.stdout).text();
      await plan.exited;
      return new RegExp(`^${host} ok=1\\b`, "m").test(text);
    }),
  );
  return hosts.filter((_, index) => free[index]);
}

/** How long rb.sh may hold a remote shard or its wait for a slot: a stuck Mac never holds the gate for rb.sh's hour. */
export const REMOTE_TIMEOUT = "600";

/** Shards per host in a sharded sweep: more gives a host that frees up early more to take, and costs one rb.sh start each. */
const SHARDS_PER_HOST = 3;

/** User plus system seconds of the last `/usr/bin/time -p` report in `text` (a remote shard's own CPU), or undefined. */
export function timedCpu(text: string) {
  const last = [...text.matchAll(/^real [\d.]+\nuser ([\d.]+)\nsys ([\d.]+)$/gm)].at(-1);
  return last ? Number(last[1]) + Number(last[2]) : undefined;
}

/** Adds a remote shard's CPU to the gate's account of the job (HOORSE_CI_CPU_LOG, one "host seconds" line each). */
export function recordRemoteCpu(host: string, text: string, env: NodeJS.ProcessEnv = process.env) {
  const seconds = timedCpu(text);
  if (seconds !== undefined && env.HOORSE_CI_CPU_LOG)
    appendFileSync(env.HOORSE_CI_CPU_LOG, `${host} ${seconds}\n`);
}

/** How rb.sh fails when the sweep did not run: rsync's partial transfer (23, 24), its timeout (124) and ssh (255). */
const TRANSPORT = new Set([23, 24, 124, 255]);
export const transportFailure = (code: number) => TRANSPORT.has(code);

interface ShardOutput {
  code: number;
  text: string;
  /** The host did not run this shard (it went away): the shard ran here, and the host takes no more. */
  lost?: boolean;
}

/**
 * A checkout of the gate's commit beside the gate tree, named `name`, for rb.sh to mirror to the other Macs: rb.sh
 * names a mirror (and counts a host busy) by the worktree it runs from, so each user of a host gets its own. The
 * gate tree itself is not fit to mirror while a job runs: the jobs write in it (the app's .nsh/types, build outputs),
 * and an rsync of it races them (exit 23).
 */
export function twinTree(tree: string, name: string) {
  const twin = join(dirname(tree), name);
  if (existsSync(twin)) return twin;
  const added = spawnSync("git", ["-C", tree, "worktree", "add", "--detach", "-q", twin, "HEAD"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return added.status === 0 ? twin : undefined;
}

/** HOORSE_SWEEP_CAPS, `host=shards,host=shards`: the most shards a host is dealt while another host could take them. */
export function shardCaps(value: string | undefined) {
  const caps: Record<string, number> = {};
  for (const entry of (value ?? "").split(",")) {
    const [host, count] = entry.split("=").map((part) => part.trim());
    if (host && Number.isInteger(Number(count)) && Number(count) >= 0) caps[host] = Number(count);
  }
  return caps;
}

/**
 * Deals shards 1..`total` to the hosts as each frees up: a Mac that finishes its shard sooner runs more of
 * them, so a host that other work keeps busy (or that is simply slower) does not hold the sweep back. A host
 * whose result `stop` accepts (one that went away) is dealt no more. A host with a cap (shardCaps) leaves
 * the rest to the others once it has had that many, for a Mac whose CPU is not the gate's to use up (the one
 * that hosts the Claude pool); it takes more only when no other host is left to.
 */
export async function dealShards<T>(
  hosts: readonly string[],
  total: number,
  run: (host: string, index: number) => Promise<T>,
  stop: (result: T) => boolean = () => false,
  caps: Record<string, number> = {},
) {
  let next = 1;
  const taken = new Map<string, number>();
  const gone = new Set<string>();
  const room = (host: string) => (taken.get(host) ?? 0) < (caps[host] ?? Infinity);
  const capped = (host: string) =>
    !room(host) && hosts.some((other) => other !== host && !gone.has(other) && room(other));
  const dealt = await Promise.all(
    hosts.map(async (host) => {
      const mine: T[] = [];
      while (next <= total && !capped(host)) {
        taken.set(host, (taken.get(host) ?? 0) + 1);
        mine.push(await run(host, next++));
        if (stop(mine.at(-1)!)) {
          gone.add(host);
          break;
        }
      }
      return mine;
    }),
  );
  return dealt.flat();
}

/**
 * One shard. A remote shard that fails to start (rb.sh could not mirror the tree or reach the host:
 * rsync meets a temp file the local shard just removed) starts once more, and then runs here, so
 * a transport failure never leaves files unswept. A sweep that ran and failed is reported as it is.
 * A host that `free` no longer finds (it fell asleep: rb.sh would wait for it) gets no second start.
 */
export async function runShard(
  isLocal: boolean,
  remote: () => Promise<ShardOutput>,
  local: () => Promise<ShardOutput>,
  free: () => Promise<boolean> = async () => true,
): Promise<ShardOutput> {
  if (isLocal) return local();
  const first = await remote();
  if (!transportFailure(first.code)) return first;
  const away = !(await free());
  const second = away ? undefined : await remote();
  if (second && !transportFailure(second.code))
    return { ...second, text: `${first.text}${second.text}` };
  const here = await local();
  return {
    ...here,
    text: `${first.text}${second?.text ?? ""}${here.text}`,
    lost: away || undefined,
  };
}

if (import.meta.main) {
  loadDevicesEnv();
  const repoRoot = resolve(import.meta.dirname, "..");
  const appDir = join(repoRoot, "packages/app");
  const env = process.env;
  const localHost = hostname().split(".")[0] ?? "";
  const rb = env.RB_SH ?? "";
  const configured = (env.HOORSE_SWEEP_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean);
  const sharding =
    env.HOORSE_CI_LOCAL_SWEEP !== "1" && existsSync(rb) && configured.includes(localHost);
  // The other Macs' shards come from a twin of the gate tree (twinTree); without one the gate tree itself.
  const remoteApp = join(twinTree(repoRoot, "gate-sweep") ?? repoRoot, "packages/app");
  const free = (host: string) =>
    freeHosts([host], rb, env, remoteApp).then((found) => found.length > 0);
  const hosts = sharding
    ? await Promise.all(configured.map((host) => host === localHost || free(host))).then((up) =>
        configured.filter((_, index) => up[index]),
      )
    : configured;
  for (const host of configured.filter((name) => !hosts.includes(name)))
    console.log(
      `ci-sweep-shards: rb.sh has no slot on ${host} (asleep, on battery, loaded or full); its shards go to the others`,
    );
  // A few shards per host, dealt as hosts free up (dealShards).
  const count = Number(env.HOORSE_SWEEP_SHARDS ?? hosts.length * SHARDS_PER_HOST);
  const shardable = sharding && hosts.length > 1 && Number.isInteger(count) && count > 1;
  if (!shardable) {
    const proc = Bun.spawn(["sh", "scripts/test-headless.sh"], {
      cwd: appDir,
      env,
      stdout: "inherit",
      stderr: "inherit",
    });
    process.exit(await proc.exited);
  }
  const sha = env.HOORSE_CI_SHA;
  const noCache = env.HOORSE_SWEEP_NO_CACHE === "1";
  const remotePath = pinnedPath(env);
  const rbNsh = nightlyEnv(env);
  const exports = [
    sha ? `HOORSE_CI_SHA=${sha}` : "",
    noCache ? "HOORSE_SWEEP_NO_CACHE=1" : "",
    env.HOORSE_SWEEP_JOBS ? `HOORSE_SWEEP_JOBS=${env.HOORSE_SWEEP_JOBS}` : "",
    env.HOORSE_TEST_RESULTS_SHARED
      ? `HOORSE_TEST_RESULTS_SHARED=${env.HOORSE_TEST_RESULTS_SHARED}`
      : "",
  ].filter(Boolean);
  const collect = async (proc: ReturnType<typeof Bun.spawn>) => {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    return { code, text: stdout + stderr };
  };
  const dealt = await dealShards(
    hosts,
    count,
    async (host, index) => {
      const shard = `${index}/${count}`;
      const local = () =>
        collect(
          Bun.spawn(["sh", "scripts/test-headless.sh"], {
            cwd: appDir,
            env: { ...env, HOORSE_SWEEP_SHARD: shard },
            stdout: "pipe",
            stderr: "pipe",
          }),
        );
      const command = [
        remotePath ? `export PATH="${remotePath}:$PATH";` : "",
        ...exports.map((entry) => `export ${entry};`),
        `export HOORSE_SWEEP_SHARD="${shard}";`,
        // time -p reports the shard's CPU, which the gate adds to the job's.
        "/usr/bin/time -p sh scripts/test-headless.sh",
      ]
        .filter(Boolean)
        .join(" ");
      const remote = () =>
        collect(
          Bun.spawn([rb, "--host", host, "--timeout", REMOTE_TIMEOUT, "--", "sh", "-c", command], {
            cwd: remoteApp,
            env: { ...env, ...(rbNsh ? { RB_NSH: rbNsh } : {}) },
            stdout: "pipe",
            stderr: "pipe",
          }),
        );
      const started = performance.now();
      const done = await runShard(host === localHost, remote, local, () => free(host));
      if (host !== localHost) recordRemoteCpu(host, done.text, env);
      const seconds = Math.round((performance.now() - started) / 1000);
      return Object.assign({ index, host, seconds }, done);
    },
    (result) => result.lost === true,
    shardCaps(env.HOORSE_SWEEP_CAPS),
  );
  const results = dealt.toSorted((a, b) => a.index - b.index);
  const logsDir = env.HOORSE_CI_SWEEP_LOGS;
  if (logsDir) mkdirSync(logsDir, { recursive: true });
  let failed = false;
  for (const result of results) {
    const label = `==> sweep shard ${result.index}/${count} on ${result.host}: ${result.code === 0 ? "ok" : `FAILED (exit ${result.code})`} in ${result.seconds} s`;
    const block = `${label}\n${result.text}${result.text.endsWith("\n") ? "" : "\n"}`;
    process.stdout.write(block);
    if (logsDir)
      writeFileSync(join(logsDir, `sweep-shard-${result.index}-${result.host}.log`), block);
    if (result.code !== 0) failed = true;
  }
  const report = aggregateShardOutputs(results.map((result) => result.text));
  if (env.HOORSE_SWEEP_REPORT) await Bun.write(env.HOORSE_SWEEP_REPORT, JSON.stringify(report));
  process.exit(failed ? 1 : 0);
}
