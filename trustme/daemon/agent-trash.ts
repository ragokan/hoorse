// Deleting an agent (`trustme.agent.delete`, agent-settings.ts): its running chats stop, then its chats and schedules
// leave the instance and its folder leaves <root>/agents, all into one folder under <root>/trash that holds what putting
// it back by hand takes (docs/trustme.md#deleting-an-agent). Chats are kept in OpenCode's export shape, which
// `experimental.session.import` takes back with the same ids.
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { removeAgentComputer } from "../opencode-plugin/src/sandbox/config";
import { ensureDir, type Json, record, writeJson } from "./agent-settings-files";

/** One OpenCode call with the daemon's own authority: its status and its JSON body. */
export type OpenCodeCall = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  query?: Record<string, string>,
) => Promise<{ status: number; data: unknown; error?: string }>;

/** What deleting an agent needs from its OpenCode instance. */
export interface AgentTrashBackend {
  /** Every chat in the folder: archived ones and subagents' too. */
  sessions(directory: string): Promise<string[]>;
  /** The chats with a running turn. */
  running(): Promise<ReadonlySet<string>>;
  interrupt(sessionID: string): Promise<void>;
  /** The chat and its messages, as `experimental.session.import` takes them. */
  exportSession(sessionID: string): Promise<Json>;
  removeSession(sessionID: string): Promise<void>;
  /** The folder's schedules (OpenCode automations), whole. */
  automations(directory: string): Promise<Json[]>;
  pauseAutomation(id: string): Promise<void>;
  resumeAutomation(id: string): Promise<void>;
  removeAutomation(id: string): Promise<void>;
}

const PAGE = 100;
const MAX_PAGES = 200;

const records = (value: unknown): Json[] =>
  Array.isArray(value)
    ? value.flatMap((row) => {
        const found = record(row);
        return found ? [found] : [];
      })
    : [];

/** The trash backend over OpenCode's HTTP API. */
export function openCodeTrash(call: OpenCodeCall): AgentTrashBackend {
  const ok = async (
    method: "GET" | "POST" | "DELETE",
    path: string,
    query?: Record<string, string>,
    gone = false,
  ) => {
    const answer = await call(method, path, query);
    if (gone && answer.status === 404) return undefined;
    if (answer.status < 200 || answer.status > 299)
      throw new Error(answer.error ?? `OpenCode answered ${answer.status} to ${method} ${path}`);
    return answer.data;
  };
  const listed = async (query: Record<string, string>) => {
    const rows: Json[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = record(
        await ok("GET", "/api/session", {
          ...query,
          limit: String(PAGE),
          ...(cursor ? { cursor } : {}),
        }),
      );
      const found = records(data?.data);
      rows.push(...found);
      const next = record(data?.cursor)?.next;
      if (found.length < PAGE || typeof next !== "string" || !next) break;
      cursor = next;
    }
    return rows;
  };
  const session = (id: string) => `/api/session/${encodeURIComponent(id)}`;
  const automation = (id: string) => `/api/experimental/automation/${encodeURIComponent(id)}`;
  return {
    async sessions(directory) {
      // A folder's list may leave subagents out, so each chat's children are asked for too.
      const found = new Set<string>();
      const queue = (await listed({ directory })).map((row) => row.id);
      while (queue.length > 0) {
        const id = queue.shift();
        if (typeof id !== "string" || found.has(id)) continue;
        found.add(id);
        for (const child of await listed({ parentID: id })) queue.push(child.id);
      }
      return [...found];
    },
    async running() {
      return new Set(
        Object.keys(record(record(await ok("GET", "/api/session/active"))?.data) ?? {}),
      );
    },
    async interrupt(id) {
      await ok("POST", `${session(id)}/interrupt`, undefined, true);
    },
    async exportSession(id) {
      const data = record(
        record(await ok("GET", `/api/experimental/session/${encodeURIComponent(id)}/export`))?.data,
      );
      if (!data || !record(data.info) || !Array.isArray(data.messages))
        throw new Error(`OpenCode exported no chat for ${id}`);
      return data;
    },
    async removeSession(id) {
      await ok("DELETE", session(id), undefined, true);
    },
    async automations(directory) {
      const data = record(await ok("GET", "/api/experimental/automation", { directory }))?.data;
      return records(data).filter(
        (row) => row.directory === directory && typeof row.id === "string",
      );
    },
    async pauseAutomation(id) {
      await ok("POST", `${automation(id)}/pause`);
    },
    async resumeAutomation(id) {
      await ok("POST", `${automation(id)}/resume`);
    },
    async removeAutomation(id) {
      await ok("DELETE", automation(id), undefined, true);
    },
  };
}

export interface TrashRequest {
  root: string;
  directory: string;
  name: string;
  /** Who deleted it (a person id). */
  by: string;
  now: Date;
  backend: AgentTrashBackend;
  /** The agent's own settings rows, kept in the trash for restoring it. */
  kept: Json;
  /** Takes the agent out of agents.json and trustme-agents.json once its folder is in the trash. */
  forget(): void;
  log?: (message: string) => void;
}

const two = (value: number) => String(value).padStart(2, "0");
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `<root>/trash/<yyyymmdd-hhmmss>-<folder>`, or `…-2`, `…-3` when a delete in the same second took that name. */
function claimTrash(root: string, directory: string, now: Date): string {
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const trash = join(root, "trash");
  ensureDir(trash);
  for (let n = 1; ; n++) {
    const folder = join(trash, `${stamp}-${basename(directory)}${n === 1 ? "" : `-${n}`}`);
    try {
      // mkdir without `recursive` is the claim: two deletes never share a folder.
      mkdirSync(folder, { mode: 0o700 });
      return folder;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || n >= 100)
        throw error;
    }
  }
}

/**
 * Moves one agent to the trash and returns its trash folder. Nothing leaves the instance until every chat is saved
 * and the folder is moved: a failure before that resumes the schedules it paused and leaves the agent as it was.
 */
export async function trashAgent(request: TrashRequest): Promise<string> {
  const { backend, directory, log } = request;
  const sessions = await backend.sessions(directory);
  const running = await backend.running();
  for (const id of sessions) if (running.has(id)) await backend.interrupt(id);
  const automations = await backend.automations(directory);
  const paused: string[] = [];
  const folder = claimTrash(request.root, directory, request.now);
  const manifest = {
    directory,
    name: request.name,
    deletedAt: request.now.getTime(),
    deletedBy: request.by,
    ...request.kept,
    sessions,
    automations,
  };
  try {
    for (const item of automations)
      if (item.status === "active" && typeof item.id === "string") {
        await backend.pauseAutomation(item.id);
        paused.push(item.id);
      }
    for (const id of sessions)
      writeJson(join(folder, "chats", `${id}.json`), await backend.exportSession(id));
    writeJson(join(folder, "deleted.json"), manifest);
    renameSync(directory, join(folder, "agent"));
  } catch (error) {
    for (const id of paused)
      await backend
        .resumeAutomation(id)
        .catch((failure: unknown) =>
          log?.(`resume ${id} after a failed delete: ${reason(failure)}`),
        );
    // Only copies are in it: the agent is still where it was.
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  try {
    request.forget();
  } catch (error) {
    renameSync(join(folder, "agent"), directory);
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  // The agent is gone for everyone: its chats and schedules leave the instance.
  const left: string[] = [];
  const remove = async (id: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      left.push(id);
      log?.(`delete ${directory}: ${id} stays in the instance: ${reason(error)}`);
    }
  };
  for (const item of automations) {
    const id = item.id;
    if (typeof id === "string") await remove(id, () => backend.removeAutomation(id));
  }
  for (const id of sessions.toReversed()) await remove(id, () => backend.removeSession(id));
  // Its computer goes with its disks: what the agent made there that matters is in its folder, now in the trash. One
  // left behind only holds disk space; the daemon's log names it.
  await removeAgentComputer(request.root, basename(directory)).catch((error: unknown) =>
    log?.(`delete ${directory}: its computer stays: ${reason(error)}`),
  );
  if (left.length > 0) writeJson(join(folder, "deleted.json"), { ...manifest, notRemoved: left });
  return folder;
}
