// The Board's background refresh: on a host that opts in (the plugin option `boardRefresh`), a loop reads
// again, every few minutes, each reading a device asked for, so the Board opens from a fresh reading and a
// restarted service is fresh within a minute. It reads what is kept (board/reader.ts's KEPT_SLOTS), one slot
// after another, each through that slot's refresher; the reads are the app's own reads (same cache, same
// owners, same token), so it needs no GitHub code of its own. One loop per OpenCode process, as the watch
// poller. Plan: ~/.local/state/hoorse/board/PLAN-v2.md §1.18.
import type { Plugin } from "@opencode/plugin";
import { reportProblemOnce } from "../runtime/problems";
import { processLoopRunning, startProcessLoop, unrefSleep } from "../runtime/process-loop";
import type { GhFailure } from "../work/gh";
import { createBoardDeps, type BoardDeps } from "./deps";
import { retryAtOf } from "./gql";
import { parseMineKey, refreshMine } from "./mine-read";
import { parseProjectKey, refreshProject } from "./project";
import { refreshPulls } from "./pulls";
import type { Read } from "./reader";
import { BOARD, type BoardSources } from "./shared";
import { storedSources } from "./sources";

const DAY_MS = 86_400_000;

/**
 * The newest time at or before `now` that is a whole number of days after `since`: the device's midnight of
 * today, so the first open of a new day finds a reading of the new day. (Over a daylight-saving change the
 * device's midnight differs from this by an hour; the device's next read then replaces the slot's key with its
 * own and the refresh follows it.)
 */
function rollSince(since: number, now: number): number {
  return now <= since ? since : since + Math.floor((now - since) / DAY_MS) * DAY_MS;
}

interface RefreshInput {
  deps: BoardDeps;
  /** The sources stored now. */
  sources: BoardSources;
  now: number;
  signal: AbortSignal;
}
/** Reads a slot again from its kept key; undefined when the key isn't one it can read (or its owner isn't allowed). */
export type Refresher = (
  input: RefreshInput,
  key: string,
) => Promise<Read<unknown> | undefined> | undefined;

/**
 * The refresher of each kept slot, in the order the loop reads them. A slot with none isn't refreshed.
 * The reading's input is in its key (the keys are parsed beside where they are made).
 */
export const REFRESHERS = {
  "board:mine:": ({ deps, sources, now }, key) => {
    const since = parseMineKey(key);
    return since === undefined ? undefined : refreshMine(deps, rollSince(since, now), sources);
  },
  "board:project:": ({ deps }, key) => {
    const project = parseProjectKey(key);
    return project === undefined ? undefined : refreshProject(deps, project);
  },
  // After the project: derived repositories come from its reading.
  "board:pulls:": ({ deps, sources }, key) => refreshPulls(deps, sources, key),
} satisfies Record<string, Refresher>;

type PassResult =
  | { kind: "ok" }
  | { kind: "busy" }
  /** `retryAt`: GitHub's rate limit is spent until then (epoch ms). */
  | { kind: "failed"; message: string; retryAt?: number };

/** After one failed pass the loop waits this long; each further failure in a row doubles it, up to the cap. */
const FAILURE_FIRST_MS = 600_000;

/**
 * How long to wait after a pass failed `failures` times in a row (1 or more): until a rate limit resets (never
 * under the usual wait, at most `refreshBackoffMaxMs`), else 10, 20, 40 and then 60 minutes.
 */
function waitAfterFailure(failures: number, retryAt: number | undefined, now: number): number {
  const wait =
    retryAt === undefined
      ? FAILURE_FIRST_MS * 2 ** (failures - 1)
      : Math.max(BOARD.refreshMs, retryAt - now);
  return Math.min(BOARD.refreshBackoffMaxMs, wait);
}

interface RefreshEnv {
  deps: () => BoardDeps;
  sources: () => Promise<BoardSources>;
  now: () => number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Test hook: the refreshers (default REFRESHERS). */
  refreshers?: Record<string, Refresher>;
  /** Test-only timing, as the watch poller's: the first pass, the wait between passes, the skip window. */
  firstMs?: number;
  everyMs?: number;
  skipMs?: number;
  report?: (message: string) => void;
}

/** Why a read didn't give a fresh reading: a failure, or the previous reading marked stale. */
function failureOf(read: Read<unknown>): GhFailure | undefined {
  if (!read.ok) return read.failure;
  if (!read.stale) return undefined;
  return read.failure ?? { ok: false, reason: "failed", message: "GitHub could not be read" };
}

export function createBoardRefresh(env: RefreshEnv) {
  const refreshers: Record<string, Refresher> = env.refreshers ?? REFRESHERS;
  let passing = false;

  /** One pass: every kept slot a device asked for and nothing read lately, one after another. */
  async function pass(signal: AbortSignal): Promise<PassResult> {
    if (passing) return { kind: "busy" };
    passing = true;
    try {
      const deps = env.deps();
      const now = env.now();
      const kept = new Map((await deps.reader.kept()).map((entry) => [entry.slot, entry.key]));
      const due: { slot: string; key: string }[] = [];
      for (const slot of Object.keys(refreshers)) {
        const key = kept.get(slot);
        if (key === undefined) continue;
        const asked = await deps.reader.askedAt(slot);
        if (asked === undefined || now - asked >= BOARD.refreshAskedMs) continue;
        const read = deps.reader.readAt(key);
        if (read !== undefined && now - read < (env.skipMs ?? BOARD.refreshSkipMs)) continue;
        due.push({ slot, key });
      }
      if (due.length === 0) return { kind: "ok" };
      // No token and gh missing or signed out is a failure like any other, and backs off the same.
      const gh = await deps.ghStatus(signal);
      if (gh !== "ok") return { kind: "failed", message: `gh is ${gh} on this host` };
      const sources = await env.sources();
      let failed: GhFailure | undefined;
      for (const { slot, key } of due) {
        if (signal.aborted) break;
        const read = await refreshers[slot]!({ deps, sources, now: env.now(), signal }, key);
        if (read === undefined) continue;
        const failure = failureOf(read);
        if (!failure) continue;
        const retryAt = retryAtOf(failure);
        // A rate limit holds for every slot: stop. The time it names is the one to wait for.
        if (retryAt !== undefined) return { kind: "failed", message: failure.message, retryAt };
        failed ??= failure;
      }
      return failed ? { kind: "failed", message: failed.message } : { kind: "ok" };
    } finally {
      passing = false;
    }
  }

  /**
   * Pass forever: the first after `refreshFirstMs`, each next `refreshMs` after the previous ends, or longer
   * after a failure (`waitAfterFailure`). A success resets it. Never throws.
   */
  async function run(signal: AbortSignal): Promise<void> {
    await env.sleep(env.firstMs ?? BOARD.refreshFirstMs, signal);
    let failures = 0;
    while (!signal.aborted) {
      let wait: number = env.everyMs ?? BOARD.refreshMs;
      try {
        const result = await pass(signal);
        if (result.kind === "ok") failures = 0;
        if (result.kind === "failed") {
          failures++;
          wait = waitAfterFailure(failures, result.retryAt, env.now());
          env.report?.(
            `The Board's background refresh failed: ${result.message}. Next try in ${Math.round(wait / 60_000)} min`,
          );
        }
      } catch (error) {
        failures++;
        wait = waitAfterFailure(failures, undefined, env.now());
        env.report?.(
          `A Board refresh failed (${error instanceof Error ? error.name : "error"}). Next try in ${Math.round(wait / 60_000)} min`,
        );
      }
      await env.sleep(wait, signal);
    }
  }

  return { pass, run };
}

const refreshKey = Symbol.for("opencode-improved.board.refresh.v1");

/** A non-negative number in the environment variable `name`, for the e2e's shortened timing. */
function numberFromEnv(name: string): number | undefined {
  const text = process.env[name];
  const value = Number(text);
  return text !== undefined && text !== "" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** Whether this process runs the refresh now (what `board.sources.get` answers as `refresh`). */
export function boardRefreshRunning(): boolean {
  return processLoopRunning(refreshKey);
}

type RefreshContext = Pick<Plugin.Context, "storage" | "options">;

/**
 * Start this process's refresh, once, when the plugin option `boardRefresh` is true and this service owns the
 * process. Every Location calls it. It runs for the life of the process, not of a Location: OpenCode unloads a
 * Location that sat idle (`location_idle_timeout`, 10 minutes on Hoorse's hosts), and a refresh that stopped with
 * the last one would not run in the hours nobody uses the Board, which is what it is for. It reads through the
 * newest Location's storage. Never throws.
 */
export function startBoardRefresh(ctx: RefreshContext): void {
  if (ctx.options.boardRefresh !== true) return;
  startProcessLoop(
    refreshKey,
    ctx,
    (current, signal) => {
      // The newest Location's storage: an older one may have been unloaded.
      const storage: RefreshContext["storage"] = {
        get: (key) => current().storage.get(key),
        set: (key, value) => current().storage.set(key, value),
        remove: (key) => current().storage.remove(key),
        scan: (options) => current().storage.scan(options),
      };
      const deps = createBoardDeps({ storage });
      return createBoardRefresh({
        deps: () => deps,
        sources: () => storedSources(storage),
        now: Date.now,
        sleep: unrefSleep,
        firstMs: numberFromEnv("OPENCODE_IMPROVED_BOARD_REFRESH_FIRST_MS"),
        everyMs: numberFromEnv("OPENCODE_IMPROVED_BOARD_REFRESH_EVERY_MS"),
        skipMs: numberFromEnv("OPENCODE_IMPROVED_BOARD_REFRESH_SKIP_MS"),
        report: (message) => {
          reportProblemOnce({ code: "board.refresh", message }, 10 * 60_000);
        },
      }).run(signal);
    },
    { outlive: true },
  );
}
