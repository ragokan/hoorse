// File helpers for the agent settings RPCs (agent-settings.ts): atomic 0600 writes in 0700 folders, the slug of a
// new agent's folder, and the JSON files an agent lives in (daemon/agents.json and the instance's
// trustme-agents.json).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isRecord } from "../opencode-plugin/src/record";

export type Json = Record<string, unknown>;

export function record(value: unknown): Json | undefined {
  return isRecord(value) ? value : undefined;
}

export function ensureDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

/** Temp file in the same folder, then rename, so a reader never sees half a file. */
export function writeAtomic(path: string, text: string | Uint8Array) {
  ensureDir(dirname(path));
  const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function readJson(path: string): Json {
  if (!existsSync(path)) return {};
  return record(JSON.parse(readFileSync(path, "utf8"))) ?? {};
}

export function writeJson(path: string, value: unknown) {
  writeAtomic(path, JSON.stringify(value, null, 2) + "\n");
}

/** The `agents` of daemon/agents.json or trustme-agents.json: one row per agent folder. */
export function readAgents(path: string): Json {
  return record(readJson(path).agents) ?? {};
}

/** Writes the `agents` with one change, keeping the file's other keys. */
export function changeAgents(path: string, change: (agents: Json) => void) {
  const file = readJson(path);
  const agents = { ...record(file.agents) };
  change(agents);
  writeJson(path, { ...file, agents });
}

/** A folder name for a new agent: lower-case ASCII words joined by dashes (at most 40 characters). */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(
      /[ıİłŁøØđĐ]/g,
      (letter) => ({ ı: "i", İ: "i", ł: "l", Ł: "l", ø: "o", Ø: "o", đ: "d", Đ: "d" })[letter]!,
    )
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "agent";
}

/**
 * Creates `<parent>/<slug>` (0700), or `<slug>-2`, `-3`, … when that folder or id is taken. mkdir without `recursive`
 * is the atomic claim: two creations at once never share a folder.
 */
export function claimFolder(
  parent: string,
  name: string,
  taken: (id: string) => boolean,
): { id: string; path: string } {
  ensureDir(parent);
  const base = slugify(name);
  for (let n = 1; n < 1000; n++) {
    const id = n === 1 ? base : `${base.slice(0, 44)}-${n}`;
    if (taken(id)) continue;
    const path = join(parent, id);
    try {
      mkdirSync(path, { mode: 0o700 });
      chmodSync(path, 0o700);
      return { id, path };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
  throw new Error("Could not find a free folder name for this agent");
}
