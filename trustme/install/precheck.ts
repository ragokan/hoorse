// Before restarting the Trustme instance or daemon: is anything running? Counts the instance's active turns, pending
// permissions and forms over its API, and the daemon's calls in flight from <root>/daemon/busy.json
// (trustme/daemon/busy.ts). A restart in the middle of a delete or an edit leaves it half done, so the pre-check first
// waits up to --wait seconds (default 30) for those calls, which take seconds; turns it only counts. Prints counts only.
// Exit 0 when everything is zero, 3 when something runs.
//   bun trustme/install/precheck.ts [--root DIR] [--wait SECONDS]
import { join, resolve } from "node:path";
import {
  Args,
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  expandHome,
  homeDir,
  readJsonFile,
  UsageError,
  waitUntil,
} from "./lib";

const INSTANCE_COUNTS = [
  ["active", "/api/session/active"],
  ["permissions", "/api/permission/request"],
  ["forms", "/api/form"],
] as const;

export interface Precheck {
  pid: unknown;
  active: number | string;
  permissions: number | string;
  forms: number | string;
  daemon: number;
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined;

const count = (body: unknown): number => {
  const wrapped = record(body);
  const data = wrapped && "data" in wrapped ? wrapped.data : body;
  if (Array.isArray(data)) return data.length;
  const object = record(data);
  if (object) return Object.keys(object).length;
  return data ? 1 : 0;
};

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists under another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The daemon's calls running now; a file whose pid is gone was left by a daemon that died mid-call. */
export function daemonCalls(root: string): number {
  const busy = record(readJsonFile(join(root, "daemon", "busy.json")));
  if (!busy || typeof busy.pid !== "number" || !Array.isArray(busy.calls)) return 0;
  return alive(busy.pid) ? busy.calls.length : 0;
}

async function instanceCounts(root: string) {
  const reg = record(readJsonFile(join(root, "opencode", "state", "opencode", "service.json")));
  if (!reg || typeof reg.url !== "string" || typeof reg.password !== "string")
    throw new Error("the instance has no registration (opencode/state/opencode/service.json)");
  const auth = "Basic " + Buffer.from(`opencode:${reg.password}`).toString("base64");
  const counts: Pick<Precheck, "active" | "permissions" | "forms"> = {
    active: 0,
    permissions: 0,
    forms: 0,
  };
  for (const [name, path] of INSTANCE_COUNTS) {
    const response = await fetch(reg.url + path, { headers: { authorization: auth } });
    counts[name] = response.ok ? count(await response.json()) : `http ${response.status}`;
  }
  return { pid: reg.pid, ...counts };
}

export async function precheck(options: { root: string; waitMs: number }): Promise<Precheck> {
  await waitUntil(() => daemonCalls(options.root) === 0, options.waitMs);
  const instance = await instanceCounts(options.root);
  return { ...instance, daemon: daemonCalls(options.root) };
}

export function idle(result: Precheck): boolean {
  return [result.active, result.permissions, result.forms, result.daemon].every(
    (value) => value === 0,
  );
}

if (import.meta.main) {
  try {
    const args = new Args(process.argv.slice(2), { values: ["root", "wait"] });
    const wait = Number(args.get("wait", "30"));
    if (!Number.isFinite(wait) || wait < 0) throw new UsageError("--wait takes seconds");
    const root = resolve(expandHome(args.get("root", join(homeDir(), ".trustme"))!));
    const result = await precheck({ root, waitMs: wait * 1000 });
    console.log(JSON.stringify(result));
    process.exit(idle(result) ? EXIT_OK : EXIT_REFUSED);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(
      `${error.message}\nusage: bun trustme/install/precheck.ts [--root DIR] [--wait SECONDS]`,
    );
    process.exit(EXIT_USAGE);
  }
}
