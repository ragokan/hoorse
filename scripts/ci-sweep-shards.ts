// Runs the headless sweep in parallel shards across the Macs in HOORSE_SWEEP_HOSTS (docs/testing.md#ci): one shard per host,
// balanced by packages/app/scripts/test-headless-times.json via HOORSE_SWEEP_SHARD=i/n. The local host runs its
// shard in this gate tree; the other hosts get theirs through rb.sh (so they use their own slots, mirrors, shared
// cargo target and result cache). Without RB_SH, or with this host off HOORSE_SWEEP_HOSTS, one local sweep.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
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

if (import.meta.main) {
  loadDevicesEnv();
  const repoRoot = resolve(import.meta.dirname, "..");
  const appDir = join(repoRoot, "packages/app");
  const env = process.env;
  const localHost = hostname().split(".")[0] ?? "";
  const rb = env.RB_SH ?? "";
  const hosts = (env.HOORSE_SWEEP_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean);
  const count = Number(env.HOORSE_SWEEP_SHARDS ?? hosts.length);
  const shardable =
    env.HOORSE_CI_LOCAL_SWEEP !== "1" &&
    Number.isInteger(count) &&
    count > 1 &&
    existsSync(rb) &&
    hosts.includes(localHost);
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
  const runs = Array.from({ length: count }, (_, idx) => {
    const index = idx + 1;
    const shard = `${index}/${count}`;
    const host = hosts[idx % hosts.length]!;
    if (host === localHost) {
      const proc = Bun.spawn(["sh", "scripts/test-headless.sh"], {
        cwd: appDir,
        env: { ...env, HOORSE_SWEEP_SHARD: shard },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { index, host, proc };
    }
    const remote = [
      remotePath ? `export PATH="${remotePath}:$PATH";` : "",
      ...exports.map((entry) => `export ${entry};`),
      `export HOORSE_SWEEP_SHARD="${shard}";`,
      "sh scripts/test-headless.sh",
    ]
      .filter(Boolean)
      .join(" ");
    const proc = Bun.spawn([rb, "--host", host, "--", "sh", "-c", remote], {
      cwd: appDir,
      env: { ...env, ...(rbNsh ? { RB_NSH: rbNsh } : {}) },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { index, host, proc };
  });
  const results = await Promise.all(
    runs.map(async ({ index, host, proc }) => {
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { index, host, code, text: stdout + stderr };
    }),
  );
  results.sort((a, b) => a.index - b.index);
  const logsDir = env.HOORSE_CI_SWEEP_LOGS;
  if (logsDir) mkdirSync(logsDir, { recursive: true });
  let failed = false;
  for (const result of results) {
    const label = `==> sweep shard ${result.index}/${count} on ${result.host}: ${result.code === 0 ? "ok" : `FAILED (exit ${result.code})`}`;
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
