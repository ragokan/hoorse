#!/usr/bin/env bun
// What one start of the plugin's own processes costs, as source under bun and as the AOT binary
// scripts/build-binaries.ts builds: the Claude launcher (per Claude launch) and mcp-supervise (per
// MCP server). Forms run interleaved, in a rotating order, after one discarded start each, so host
// load hits every form alike. CPU (user + system) and peak resident size come from the process's own
// wait4 resource usage, which stays meaningful on a loaded host where wall time does not.
//
//   bun scripts/bench/process-start.ts --launcher artifacts/claude-launcher-darwin-arm64 \
//     --supervise artifacts/mcp-supervise-darwin-arm64 --bun ~/.bun/bin/bun --bun ~/.bun-canary/bin/bun \
//     --runs 10 --out start.json
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    launcher: { type: "string" },
    supervise: { type: "string" },
    bun: { type: "string", multiple: true },
    runs: { type: "string", default: "10" },
    out: { type: "string" },
  },
});
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs takes a whole number");
const runtimes = values.bun?.length ? values.bun : [process.execPath];
const root = path.resolve(import.meta.dir, "../..");
const launcherSource = path.join(root, "packages/oc-plugin/src/accounts/claude/launcher.ts");
const superviseSource = path.join(root, "packages/oc-plugin/src/mcp-supervise/mcp-supervise.ts");

const version = (bun: string) =>
  Bun.spawnSync([bun, "--version"]).stdout.toString().trim() +
  (/canary/.test(bun) ? " (canary)" : "");

interface Form {
  name: string;
  command: string[];
  binary?: string;
  env?: Record<string, string>;
}
interface Sample {
  wallMs: number;
  cpuMs: number;
  rssMb: number;
}

const dir = await mkdtemp(path.join(tmpdir(), "process-start-"));
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/**
 * Source under each bun, then the binary. Bun keeps one transpile cache entry per file, so two versions
 * run in turn would each find the other's entry and re-transpile every start (about 100 ms of CPU more):
 * each form has a cache of its own, as a host that runs one bun has, and one form has none.
 */
function sourceForms(command: (bun: string) => string[]): Form[] {
  const forms: Form[] = runtimes.map((bun, index) => ({
    name: `source, bun ${version(bun)}`,
    command: command(bun),
    env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(dir, `transpile-cache-${index}`) },
  }));
  forms.push({
    name: `source, bun ${version(runtimes[0]!)}, no transpile cache`,
    command: command(runtimes[0]!),
    env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
  });
  return forms;
}

function launcherForms(): Form[] {
  const forms = sourceForms((bun) => [bun, launcherSource]);
  if (values.launcher)
    forms.push({ name: "AOT binary", command: [values.launcher], binary: values.launcher });
  return forms;
}

/** The wrapper script the plugin writes for a launcher: bash, then exec. */
async function wrapperFor(name: string, command: string[], options: string) {
  const script = path.join(dir, `wrapper-${name.replace(/\W+/g, "-")}`);
  await writeFile(
    script,
    [
      "#!/usr/bin/env bash",
      `export OPENCODE_IMPROVED_CC_PROXY_OPTIONS=${quote(options)}`,
      `exec ${command.map(quote).join(" ")} "$@"`,
      "",
    ].join("\n"),
  );
  await chmod(script, 0o700);
  return script;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};

async function measure(forms: Form[], run: (form: Form) => Promise<Sample>) {
  const samples = new Map<string, Sample[]>(forms.map((form) => [form.name, []]));
  for (let round = -1; round < runs; round++) {
    // One discarded round first; then each round starts the forms in a different order.
    const shift = Math.max(round, 0);
    for (let i = 0; i < forms.length; i++) {
      const form = forms[(i + shift) % forms.length]!;
      const sample = await run(form);
      if (round >= 0) samples.get(form.name)!.push(sample);
    }
  }
  return forms.map((form) => {
    const taken = samples.get(form.name)!;
    const of = (pick: (s: Sample) => number) => {
      const v = taken.map(pick);
      return { median: median(v), min: Math.min(...v), max: Math.max(...v), values: v };
    };
    return {
      name: form.name,
      sizeMb: form.binary ? Bun.file(form.binary).size / 1e6 : undefined,
      wallMs: of((s) => s.wallMs),
      cpuMs: of((s) => s.cpuMs),
      rssMb: of((s) => s.rssMb),
    };
  });
}

const usageOf = (usage: {
  cpuTime: { user: bigint | number; system: bigint | number };
  maxRSS: bigint | number;
}) => ({
  cpuMs: Number(BigInt(usage.cpuTime.user) + BigInt(usage.cpuTime.system)) / 1000,
  rssMb: Number(usage.maxRSS) / 2 ** 20,
});

// The launcher: a stub cc-proxy that exits at once stands in for the exec target; the initialization
// message goes through the Bash feeder, the path every Claude launch takes.
async function launcherReport() {
  const stub = path.join(dir, "cc-proxy");
  await writeFile(stub, "#!/bin/sh\nexit 0\n");
  await chmod(stub, 0o755);
  const options = path.join(dir, "options");
  await writeFile(options, stub);
  const marker = "<cc-proxy:v1:s=c2Vz;p=;f=;u=0;g=0>";
  const init =
    JSON.stringify({
      type: "control_request",
      request_id: "1",
      request: { subtype: "initialize", systemPrompt: "hello " + marker },
    }) + "\n";
  const env = {
    PATH: process.env.PATH!,
    HOME: dir,
    TMPDIR: dir,
    OPENCODE_IMPROVED_CC_PROXY_OPTIONS: options,
  };
  const forms: Form[] = [];
  for (const form of launcherForms()) {
    forms.push({ ...form, name: `direct: ${form.name}` });
    const script = await wrapperFor(form.name, form.command, options);
    forms.push({
      name: `wrapper: ${form.name}`,
      command: [script],
      binary: form.binary,
      ...(form.env ? { env: form.env } : {}),
    });
  }
  const launches = await measure(forms, async (form) => {
    const started = performance.now();
    const done = Bun.spawnSync([...form.command, "--output-format", "stream-json"], {
      env: { ...env, ...form.env },
      stdin: Buffer.from(init),
      stdout: "pipe",
      stderr: "pipe",
    });
    const wallMs = performance.now() - started;
    if (done.exitCode !== 0)
      throw new Error(`${form.name} exited ${done.exitCode}: ${done.stderr}`);
    return { wallMs, ...usageOf(done.resourceUsage!) };
  });
  // execve replaces the launcher with cc-proxy, and the peak resident size of the process then
  // restarts: a launch that stops at a cc-proxy that is not there shows the launcher's own.
  const peaks = await measure(
    forms.filter((form) => form.name.startsWith("direct: ")),
    async (form) => {
      const done = Bun.spawnSync(form.command, {
        env: {
          ...env,
          ...form.env,
          OPENCODE_IMPROVED_CC_PROXY_OPTIONS: "",
          OPENCODE_IMPROVED_CC_PROXY_PATH: "/nonexistent/cc-proxy",
        },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      return { wallMs: 0, ...usageOf(done.resourceUsage!) };
    },
  );
  return { launches, peaks };
}

// mcp-supervise: start it around a one-line shell MCP server, time it to the answer to initialize,
// then close its input and let it shut the server down. The same server stands under every form.
async function superviseReport() {
  const server = path.join(dir, "server.sh");
  await writeFile(
    server,
    `#!/bin/sh
while IFS= read -r line; do
  case $line in *'"initialize"'*) printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{}}}' ;; esac
done
`,
  );
  await chmod(server, 0o755);
  const request =
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n";
  const forms = sourceForms((bun) => [
    bun,
    "--no-env-file",
    "--config=/dev/null",
    superviseSource,
    server,
  ]);
  if (values.supervise)
    forms.push({
      name: "AOT binary",
      command: [values.supervise, server],
      binary: values.supervise,
    });
  return measure(forms, async (form) => {
    const started = performance.now();
    const child = Bun.spawn(form.command, {
      env: { PATH: process.env.PATH!, HOME: dir, ...form.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    child.stdin.write(request);
    await child.stdin.flush();
    const reader = child.stdout.getReader();
    let text = "";
    while (!text.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`${form.name} closed before answering initialize`);
      text += new TextDecoder().decode(value);
    }
    const wallMs = performance.now() - started;
    child.stdin.end();
    await child.exited;
    return { wallMs, ...usageOf(child.resourceUsage()!) };
  });
}

function table(title: string, rows: Awaited<ReturnType<typeof measure>>) {
  // Each form is compared with the first form that has the same kind of start (direct or wrapper).
  const kind = (name: string) => (name.split(": ")[1] === undefined ? "" : name.split(": ")[0]);
  console.log(`\n### ${title}\n`);
  console.log(
    "| Form | CPU per start (ms) | Wall (ms) | Peak RSS (MB) | File (MB) |\n| --- | --- | --- | --- | --- |",
  );
  for (const row of rows) {
    const base = rows.find((other) => kind(other.name) === kind(row.name))!;
    const cell = (m: { median: number; min: number; max: number }, ref: number) =>
      `${m.median.toFixed(1)} (${m.min.toFixed(1)}-${m.max.toFixed(1)})${
        row === base ? "" : ` ${Math.round((m.median / ref - 1) * 100)}%`
      }`;
    console.log(
      `| ${row.name} | ${cell(row.cpuMs, base.cpuMs.median)} | ${cell(row.wallMs, base.wallMs.median)} | ${cell(row.rssMb, base.rssMb.median)} | ${row.sizeMb?.toFixed(0) ?? "-"} |`,
    );
  }
}

try {
  const result: Record<string, unknown> = {
    runs,
    load: loadavg(),
    platform: `${process.platform}-${process.arch}`,
  };
  if (values.launcher || !values.supervise) {
    const launcher = await launcherReport();
    result.launcher = launcher;
    table(`Claude launcher, ${runs} starts each, interleaved`, launcher.launches);
    console.log(
      "\nPeak resident size of the launcher itself (a launch that stops at a missing cc-proxy):\n",
    );
    for (const row of launcher.peaks)
      console.log(
        `- ${row.name.replace("direct: ", "")}: ${row.rssMb.median.toFixed(1)} MB (${row.rssMb.min.toFixed(1)}-${row.rssMb.max.toFixed(1)})`,
      );
  }
  if (values.supervise) {
    const supervise = await superviseReport();
    result.supervise = supervise;
    table(`mcp-supervise to the answer to initialize, ${runs} starts each, interleaved`, supervise);
  }
  console.log(
    `\nhost load ${loadavg()
      .map((x) => x.toFixed(1))
      .join(" ")} (after)`,
  );
  if (values.out) await Bun.write(values.out, JSON.stringify(result, null, 2) + "\n");
} finally {
  await rm(dir, { recursive: true, force: true });
}
