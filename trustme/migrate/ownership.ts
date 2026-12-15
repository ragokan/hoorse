// The one-time move of a live Trustme root to owners (INTERFACES.md §3). Before it, an agent was everyone's unless
// private, and one person saw them all; after it, each agent is one person's and the people it is shared with.
//
// Every agent's owner is the first person its row lists (its creator in the old Trustme), else the local person; a
// private agent stays shared with the rest of its list, any other starts shared with no one. people.json loses seesAll.
// Nothing else changes: main sessions stay, and no folder or conversation is touched.
//
// A dry run by default: prints each agent and each person's agents before and after. --apply first copies both files
// to <root>/staging/ownership-<time>/, then writes them (0600, through a temporary file). A second run changes nothing.
//   bun trustme/migrate/ownership.ts --root ~/.trustme [--owner <agent folder name>=<person id>]... [--apply]
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";

type Json = Record<string, unknown>;

function record(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function list(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && id !== "")
    : [];
}

export interface OwnershipInput {
  agents: Json;
  people: Json;
  /** Agent folders under <root>/agents, rows or not. */
  folders: string[];
  /** Owners by agent folder, over the first listed person. */
  owners?: Record<string, string>;
}

export interface OwnershipPlan {
  agents: Json;
  people: Json;
  /** One line per agent, then one per person. */
  report: string[];
  changed: boolean;
}

interface Rule {
  owner: string;
  sharedWith: string[];
}

function oldSees(person: Json, row: Json): boolean {
  return (
    person.seesAll === true ||
    row.private !== true ||
    list(row.sharedWith).includes(String(person.id))
  );
}

function newSees(person: Json, rule: Rule): boolean {
  return rule.owner === person.id || rule.sharedWith.includes(String(person.id));
}

/** The agent's rule after the move, and how it got there. */
function ruleFor(
  row: Json,
  known: boolean,
  ids: Set<string>,
  local: string,
  chosen: string | undefined,
): { rule: Rule; note: string } {
  if (typeof row.owner === "string" && row.owner) {
    const owner = row.owner;
    return {
      rule: { owner, sharedWith: list(row.sharedWith).filter((id) => id !== owner) },
      note: "already owned",
    };
  }
  const listed = list(row.sharedWith).filter((id) => ids.has(id));
  const owner = chosen ?? listed[0] ?? local;
  const isPrivate = row.private === true;
  const sharedWith = isPrivate ? [...new Set(listed.filter((id) => id !== owner))] : [];
  let was = "no row (everyone's)";
  if (known) was = `${isPrivate ? "private" : "everyone's"}, listed [${listed.join(", ")}]`;
  return { rule: { owner, sharedWith }, note: `was ${was}${chosen ? ", owner chosen" : ""}` };
}

function without(row: Json, key: string): Json {
  const copy = { ...row };
  delete copy[key];
  return copy;
}

export function planOwnership(input: OwnershipInput): OwnershipPlan {
  const people = Array.isArray(input.people.people)
    ? input.people.people.map((row) => record(row) ?? {})
    : [];
  const ids = new Set(people.map((person) => String(person.id)));
  const local = String(input.people.local);
  if (!ids.has(local)) throw new Error(`people.json: local ${local} is not one of the people`);
  const rows = record(input.agents.agents) ?? {};
  const folders = [...new Set([...Object.keys(rows), ...input.folders])].sort();
  for (const [folder, owner] of Object.entries(input.owners ?? {})) {
    if (!folders.includes(folder)) throw new Error(`--owner: no agent at ${folder}`);
    if (!ids.has(owner)) throw new Error(`--owner: ${owner} is not one of the people`);
  }
  const next: Json = {};
  const report: string[] = [];
  const before = new Map<string, string[]>();
  const after = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, id: string, name: string) =>
    map.set(id, [...(map.get(id) ?? []), name]);
  for (const folder of folders) {
    const row = record(rows[folder]) ?? {};
    const { rule, note } = ruleFor(row, folder in rows, ids, local, input.owners?.[folder]);
    next[folder] = { ...without(row, "private"), owner: rule.owner, sharedWith: rule.sharedWith };
    const name = basename(folder);
    report.push(
      `${name}: owner ${rule.owner}, shared with [${rule.sharedWith.join(", ")}] (${note})`,
    );
    for (const person of people) {
      if (oldSees(person, row)) add(before, String(person.id), name);
      if (newSees(person, rule)) add(after, String(person.id), name);
    }
  }
  for (const person of people) {
    const id = String(person.id);
    const was = before.get(id) ?? [];
    const now = after.get(id) ?? [];
    const lost = was.filter((name) => !now.includes(name));
    report.push(
      `${id}: ${was.length} → ${now.length} agents; now [${now.join(", ")}]; no longer [${lost.join(", ")}]`,
    );
  }
  const nextPeople = {
    ...input.people,
    people: people.map((person) => without(person, "seesAll")),
  };
  const nextAgents = { ...input.agents, agents: next };
  const changed =
    JSON.stringify(nextAgents) !== JSON.stringify(input.agents) ||
    JSON.stringify(nextPeople) !== JSON.stringify(input.people);
  return { agents: nextAgents, people: nextPeople, report, changed };
}

function writePrivate(file: string, value: unknown) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, file);
}

function parseArgs(argv: string[]) {
  let root: string | undefined;
  let apply = false;
  const owners: Record<string, string> = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--apply") apply = true;
    else if (arg === "--root") root = argv[++index];
    else if (arg === "--owner") {
      const [slug, person] = (argv[++index] ?? "").split("=");
      if (!slug || !person) throw new Error("--owner takes <agent folder name>=<person id>");
      owners[slug] = person;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (!root) throw new Error("--root is required");
  return { root: resolve(root), apply, owners };
}

function main() {
  const { root, apply, owners } = parseArgs(process.argv.slice(2));
  const agentsFile = join(root, "daemon", "agents.json");
  const peopleFile = join(root, "daemon", "people.json");
  const agentsDir = join(root, "agents");
  const folders = existsSync(agentsDir)
    ? readdirSync(agentsDir)
        .filter((name) => !name.startsWith(".") && statSync(join(agentsDir, name)).isDirectory())
        .map((name) => join(agentsDir, name))
    : [];
  const plan = planOwnership({
    agents: existsSync(agentsFile)
      ? (record(JSON.parse(readFileSync(agentsFile, "utf8"))) ?? {})
      : {},
    people: record(JSON.parse(readFileSync(peopleFile, "utf8"))) ?? {},
    folders,
    owners: Object.fromEntries(
      Object.entries(owners).map(([slug, person]) => [join(agentsDir, slug), person]),
    ),
  });
  for (const line of plan.report) console.log(line);
  if (!plan.changed) {
    console.log("nothing to change");
    return;
  }
  if (!apply) {
    console.log("dry run: pass --apply to write");
    return;
  }
  const backup = join(
    root,
    "staging",
    `ownership-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  if (existsSync(agentsFile)) copyFileSync(agentsFile, join(backup, "agents.json"));
  copyFileSync(peopleFile, join(backup, "people.json"));
  writePrivate(agentsFile, plan.agents);
  writePrivate(peopleFile, plan.people);
  console.log(`applied; the files before are in ${backup}`);
}

if (import.meta.main) main();
