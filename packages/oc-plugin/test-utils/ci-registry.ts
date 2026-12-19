// The processes a CI run starts outside its steps' process groups, which reap() (ci-local-guard.ts)
// stops when a job or the run ends, or when a later run recovers a run that did not finish. A
// launcher that detaches what it starts runs it through ciCommand(): before the command runs, the
// process appends "<pid> <start time>" to the registry CI_LOCAL_REGISTRY names, then execs it, so it
// is registered before it can start anything, and a reused PID is never taken for it. Outside CI the
// command runs as given. Node and Bun both load this file: Playwright's workers import it too.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const REGISTRY = "CI_LOCAL_REGISTRY";

/** A process by its PID and start time (ps lstart, C locale): a reused PID has another. */
export interface Identity {
  pid: number;
  started: string;
  command?: string;
  /** Found by a reap under a registered process, not registered itself: it names no group. */
  found?: boolean;
}

/** A start time as ps prints it in the C locale, spaces collapsed. */
export const START = /^\w{3} \w{3} \d{1,2} \d\d:\d\d:\d\d \d{4}$/;

/** Whether a process (or, negative, a group) exists; a probe that fails otherwise counts as yes. */
export function exists(target: number) {
  try {
    return process.kill(target, 0);
  } catch (error) {
    return !(
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

/** When the process started; null once it is gone; undefined when that cannot be told. */
export function startedAt(pid: number): string | null | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
  if (!exists(pid)) return null;
  const env = { ...process.env, LC_ALL: "C" };
  const ps = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env });
  const started = (ps.stdout ?? "").trim().split(/\s+/).join(" ");
  if (ps.status === 0 && START.test(started)) return started;
  return exists(pid) ? undefined : null;
}

// The shell registers its own PID, which exec keeps for the command; a failed write runs nothing.
const REGISTER =
  'r=$1; shift; s=$(LC_ALL=C /bin/ps -o lstart= -p $$) && [ -n "$s" ] && echo "$$ $s" >> "$r" && exec "$@"; exit 127';

/** The argv that registers itself in `registry` and then runs `argv`; without one, `argv`. */
export function ciCommand(argv: readonly string[], registry = process.env[REGISTRY]) {
  return registry ? ["/bin/sh", "-c", REGISTER, "ci-register", registry, ...argv] : [...argv];
}

/** A registry's processes; undefined when it is missing or a line is not one: unconfirmed. */
export function registered(registry: string): Identity[] | undefined {
  let text: string;
  try {
    text = readFileSync(registry, "utf8");
  } catch {
    return undefined;
  }
  const found = text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [pid, ...started] = line.trim().split(/\s+/);
      return { pid: Number(pid), started: started.join(" ") };
    });
  const valid = ({ pid, started }: Identity) =>
    Number.isSafeInteger(pid) && pid > 1 && START.test(started);
  return found.every(valid) ? found : undefined;
}
