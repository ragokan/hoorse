// The Trustme migrator: reads a snapshot copy of the old trustme database and the old ~/trustme folders (read-only),
// and writes the idempotent migration outputs under --root (default ~/.trustme). --dry-run prints the plan and writes
// nothing. Instance-dependent steps (project icons via projects.update, paused automation) live in apply.ts.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { renderLucideIconPng } from "./icons";
import {
  buildPlan,
  daemonAgentsDocument,
  manifestDocument,
  peopleDocument,
  peopleInstructionsDocument,
  trustmeAgentsDocument,
  type HostConfig,
  type MigrationPlan,
  type PlanOptions,
} from "./plan";

export const DEFAULT_HOST_CONFIG = join(
  homedir(),
  ".local",
  "state",
  "trustme-hoorse",
  "migrate-host.json",
);

export interface RunOptions extends PlanOptions {
  dryRun?: boolean;
}

export interface MigrationOutcome {
  plan: MigrationPlan;
  dryRun: boolean;
  /** Migration-owned files whose content changed (relative to root). */
  changed: string[];
  /** Old agent files copied into the target (relative to root). */
  copied: string[];
  /** Old agent files already present in the target with different content; left untouched. */
  kept: string[];
}

export function readHostConfig(file: string): HostConfig {
  if (!existsSync(file)) throw new Error(`host config not found: ${file}`);
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("host config is not an object");
  const config = parsed as HostConfig;
  if (config.private !== undefined) {
    if (
      typeof config.private !== "object" ||
      config.private === null ||
      Array.isArray(config.private)
    )
      throw new Error("host config private must be an object of slug -> boolean");
    for (const [slug, value] of Object.entries(config.private))
      if (typeof value !== "boolean")
        throw new Error(`host config private.${slug} must be boolean`);
  }
  if (config.owners !== undefined) {
    if (typeof config.owners !== "object" || config.owners === null || Array.isArray(config.owners))
      throw new Error("host config owners must be an object of slug -> person id");
    for (const [slug, value] of Object.entries(config.owners))
      if (typeof value !== "string" || !value)
        throw new Error(`host config owners.${slug} must be a person id`);
  }
  return config;
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function writeIfChanged(
  root: string,
  rel: string,
  content: string | Buffer,
  mode: number,
  changed: string[],
): void {
  const path = join(root, rel);
  ensureDir(dirname(path));
  const bytes = typeof content === "string" ? Buffer.from(content) : content;
  if (existsSync(path)) {
    const existing = readFileSync(path);
    if (existing.equals(bytes) && (statSync(path).mode & 0o777) === mode) return;
  }
  writeFileSync(path, bytes);
  chmodSync(path, mode);
  changed.push(rel);
}

function copyAgentFolder(
  root: string,
  sourceDir: string,
  targetDir: string,
  relBase: string,
  copied: string[],
  kept: string[],
): void {
  ensureDir(targetDir);
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const source = join(sourceDir, entry.name);
    const target = join(targetDir, entry.name);
    const rel = `${relBase}/${entry.name}`;
    const info = lstatSync(source);
    if (info.isSymbolicLink()) throw new Error(`symlink not supported in agent folder: ${source}`);
    if (info.isDirectory()) {
      copyAgentFolder(root, source, target, rel, copied, kept);
      continue;
    }
    if (!info.isFile()) throw new Error(`unsupported entry in agent folder: ${source}`);
    ensureDir(dirname(target));
    if (existsSync(target)) {
      const existing = readFileSync(target);
      const incoming = readFileSync(source);
      if (existing.equals(incoming)) continue;
      kept.push(relative(root, target));
      continue;
    }
    const bytes = readFileSync(source);
    writeFileSync(target, bytes);
    chmodSync(target, info.mode & 0o111 ? 0o700 : 0o600);
    copied.push(relative(root, target));
  }
}

export function applyPlan(plan: MigrationPlan): MigrationOutcome {
  const outcome: MigrationOutcome = { plan, dryRun: false, changed: [], copied: [], kept: [] };
  const root = plan.root;
  ensureDir(root);
  ensureDir(join(root, "agents"));
  ensureDir(join(root, "daemon"));
  ensureDir(join(root, "opencode", "config", "opencode"));
  ensureDir(join(root, "migrate", "icons"));
  for (const agent of plan.agents) {
    copyAgentFolder(
      root,
      agent.sourceDir,
      agent.dir,
      `agents/${agent.slug}`,
      outcome.copied,
      outcome.kept,
    );
    writeIfChanged(
      root,
      `agents/${agent.slug}/opencode.json`,
      `${JSON.stringify({ default_agent: agent.id }, null, 2)}\n`,
      0o600,
      outcome.changed,
    );
  }
  writeIfChanged(
    root,
    "opencode/config/opencode/trustme-agents.json",
    trustmeAgentsDocument(plan),
    0o600,
    outcome.changed,
  );
  writeIfChanged(root, "daemon/agents.json", daemonAgentsDocument(plan), 0o600, outcome.changed);
  writeIfChanged(root, "daemon/people.json", peopleDocument(plan), 0o600, outcome.changed);
  const instructions = peopleInstructionsDocument(plan);
  if (instructions !== null)
    writeIfChanged(root, "daemon/people-instructions.json", instructions, 0o600, outcome.changed);
  for (const avatar of plan.people.avatars) {
    if (!existsSync(avatar.source)) throw new Error(`avatar not found: ${avatar.source}`);
    const bytes = readFileSync(avatar.source);
    writeIfChanged(root, join("daemon", avatar.target), bytes, 0o600, outcome.changed);
  }
  for (const agent of plan.agents) {
    const png = renderLucideIconPng(agent.icon, agent.color);
    writeIfChanged(root, `migrate/icons/${agent.slug}.png`, png, 0o600, outcome.changed);
  }
  writeIfChanged(root, "migrate/manifest.json", manifestDocument(plan), 0o600, outcome.changed);
  return outcome;
}

export function runMigration(options: RunOptions): MigrationOutcome {
  const plan = buildPlan(options);
  if (options.dryRun) return { plan, dryRun: true, changed: [], copied: [], kept: [] };
  return applyPlan(plan);
}

function planLine(agent: MigrationPlan["agents"][number]): string {
  const { stats } = agent;
  return (
    `${agent.slug}  "${agent.name}"  model=${agent.model}  owner=${agent.owner}  ` +
    `sharedWith=[${agent.sharedWith.join(",")}]  files=${stats.files}  memoryFiles=${stats.memoryFiles}  ` +
    `memoryEntries=${stats.memoryEntries}  bytes=${stats.bytes}  icon=${agent.icon}/${agent.color}`
  );
}

export function formatPlan(plan: MigrationPlan, outcome?: MigrationOutcome): string {
  const lines: string[] = [];
  lines.push(
    `Trustme migration ${outcome?.dryRun === false ? "apply" : "dry run"} ${outcome?.dryRun === false ? "(files written below)" : "(no files written)"}`,
  );
  lines.push(`snapshot: ${plan.snapshot}`);
  lines.push(`source:   ${plan.source}`);
  lines.push(`root:     ${plan.root}`);
  lines.push(`agents (${plan.agents.length}):`);
  for (const agent of [...plan.agents].sort((a, b) => a.slug.localeCompare(b.slug)))
    lines.push(`  ${planLine(agent)}`);
  lines.push(
    `people (${plan.people.data.people.length}): ${plan.people.data.people.map((p) => p.id).join(", ")}  local=${plan.people.data.local}  avatars=${plan.people.avatars.length}  instructions=${plan.people.instructions.length}`,
  );
  lines.push(`automations (${plan.automations.length}):`);
  for (const automation of plan.automations)
    lines.push(
      `  ${automation.agent}  "${automation.name}"  trigger=${automation.trigger.type}(${automation.trigger.cron}, ${automation.trigger.tz})  paused=${automation.paused}`,
    );
  lines.push(`unmapped / not carried (${plan.unmapped.length}):`);
  for (const note of plan.unmapped) lines.push(`  - ${note}`);
  if (outcome && outcome.dryRun === false) {
    lines.push(`written: ${outcome.changed.length} changed, ${outcome.copied.length} copied`);
    for (const file of outcome.changed) lines.push(`  changed ${file}`);
    for (const file of outcome.copied) lines.push(`  copied ${file}`);
    for (const file of outcome.kept) lines.push(`  kept (existing differs) ${file}`);
  }
  return lines.join("\n");
}

interface CliArgs {
  snapshot: string;
  source: string;
  root: string;
  config: string;
  dryRun: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const home = homedir();
  const args: CliArgs = {
    snapshot: "",
    source: join(home, "trustme"),
    root: join(home, ".trustme"),
    config: DEFAULT_HOST_CONFIG,
    dryRun: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    const next = () => {
      const value = argv[++index];
      if (!value) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === "--snapshot") args.snapshot = next();
    else if (arg === "--source") args.source = next();
    else if (arg === "--root") args.root = next();
    else if (arg === "--config") args.config = next();
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: bun trustme/migrate/migrate.ts --snapshot <sqlite copy> [--source ~/trustme] [--root ~/.trustme] [--config <host-config.json>] [--dry-run]",
      );
      process.exit(0);
    } else throw new Error(`unknown argument ${arg}`);
  }
  if (!args.snapshot) throw new Error("--snapshot <sqlite copy> is required");
  return args;
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const config = readHostConfig(args.config);
    const outcome = runMigration({
      snapshot: args.snapshot,
      source: args.source,
      root: args.root,
      config,
      dryRun: args.dryRun,
    });
    console.log(formatPlan(outcome.plan, outcome));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
