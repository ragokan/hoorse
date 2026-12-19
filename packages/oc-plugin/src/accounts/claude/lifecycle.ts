import { Cause, Effect } from "effect";
import type { Plugin } from "@opencode/plugin";
import { isAbsolute, join, resolve } from "node:path";
import type { startApp } from "cc-proxy";
import { assertIsolatedRoot, readConfigFile } from "cc-proxy/control";
import { resolvePaths } from "cc-proxy/control";
import { externalPool, type ProxyPool } from "./external";
import { isBindFailure, LoopbackBindError } from "cc-proxy/control";
import { serviceRole, type ServiceRole } from "../../runtime/service-role";
import { pluginService } from "../../runtime/service";
import { scopedPromise } from "../../runtime/promise";
import { backoff, unrefTimers } from "cc-proxy/control";
import { unsetEnvironment } from "../../runtime/environment";
import { isStateBusy } from "cc-proxy/control";
import { imageBudgetFetch } from "../../media/upstream";
import { reportFiberFailure } from "../../runtime/fiber-failures";
import { reportProblem, reportProblemOnce } from "../../runtime/problems";
import { remotePoolOf } from "./remote";

const AUTH_PROBLEM_QUIET_MS = 6 * 60 * 60_000;

const slot = Symbol.for("opencode-improved.cc-proxy.inprocess.v1");
const ownerKey = Symbol.for("opencode-improved.cc-proxy.owner.v1");
interface Owner {
  root: string;
  url?: string;
  /** The running pool, for callers such as the Claude auth-error feedback: this process's, or the pool host's. */
  pool?: ProxyPool;
  status: ProxyLifecycleState;
  ready: Promise<ProxyLifecycleState>;
  warned?: boolean;
}
const globals = globalThis as typeof globalThis & {
  [slot]?: Owner;
  [ownerKey]?: {
    enabled: boolean;
    /** The pool runs in a cc-proxy pool host, read over its control API (`OWNER=external`). */
    external?: boolean;
    role?: ServiceRole;
    invalidOverride?: boolean;
    argvWarned?: boolean;
    overrideWarned?: boolean;
  };
};
export function proxyOwnerFor(argv: readonly string[], override?: string): ServiceRole {
  // `external` owns nothing here either: the pool is a pool host's, which this process only reads.
  if (override === "0" || override === "external") return "non-owner";
  if (override === "1") return "owner";
  return serviceRole(argv);
}

// Capture at import, before setup or any child launch. Preserve an earlier loader's decision.
const override = process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER;
const role = proxyOwnerFor(process.argv, override);
const ownership = (globals[ownerKey] ??= {
  enabled: role === "owner",
  external: override === "external",
  role,
  invalidOverride:
    override !== undefined && override !== "1" && override !== "0" && override !== "external",
});
unsetEnvironment(["OPENCODE_IMPROVED_CC_PROXY_OWNER"]);
export function activeProxyRoot() {
  return globals[slot]?.root;
}
export function activeProxyPool() {
  const owner = globals[slot];
  return owner?.status === "started" ? owner.pool : undefined;
}
const poolObservers = new Set<() => void>();
/** Runs `listener` whenever the in-process pool starts or stops. */
export function observeProxyPool(listener: () => void) {
  poolObservers.add(listener);
  return () => {
    poolObservers.delete(listener);
  };
}
function poolChanged() {
  for (const listener of poolObservers) listener();
}
/**
 * The running pool, after waiting up to `timeoutMs` for one that is still starting. "off" when
 * this process does not own the proxy, "failed" when it owns one that is not running.
 */
export async function readyProxyPool(timeoutMs: number) {
  const owner = globals[slot];
  if (!owner) return "off" as const;
  if (owner.status !== "started") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      owner.ready,
      new Promise((done) => {
        timer = setTimeout(done, timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
  }
  return activeProxyPool() ?? ("failed" as const);
}
export async function activeProxyUrl() {
  const owner = globals[slot];
  await owner?.ready;
  return owner?.url;
}
export interface ProxyLifecycleDependencies {
  start?: typeof startApp;
  warn?: (message: string) => void;
  context?: Plugin.Context;
  recovered?: () => void;
  /** Private fixtures shorten capped exponential backoff. */
  retryMs?: number;
}
export type ProxyLifecycleState = "off" | "started" | "failed";

/** The wait before each retry: `retryMs` (1 s), doubling five times, never beyond 30 s. */
const activationBackoff = (retryMs = 1000) => backoff(retryMs, { capMs: 30_000, maxExponent: 5 });

export function reportProxyActivationFailure() {
  console.warn("cc-proxy: activation failed; continuing without an owned proxy");
}

/**
 * This process reads the pool host's pool instead of owning one. Nothing starts here, so there is
 * nothing to retry: a host that is down or starting makes each read fail until it answers. The
 * control API is at `ccProxyUrl`, else the port `config.json` names; its token is in the root.
 */
async function startExternal(root: string, options: Record<string, unknown>) {
  const existing = globals[slot];
  if (existing) return existing.status === "started" ? "started" : existing.ready;
  let url = typeof options.ccProxyUrl === "string" ? options.ccProxyUrl : undefined;
  if (!url) {
    try {
      url = `http://127.0.0.1:${readConfigFile(join(root, "config.json")).port}`;
    } catch {
      reportProblem({
        code: "cc-proxy.activation",
        message: "cc-proxy: activation failed; config could not be read; set ccProxyUrl explicitly",
      });
      return "failed" as const;
    }
  }
  globals[slot] = {
    root,
    url,
    pool: externalPool({ url, tokenPath: join(root, "secrets/api-token") }),
    status: "started",
    ready: Promise.resolve("started" as const),
  };
  poolChanged();
  return "started" as const;
}

/** One retained worker, with a fresh scoped acquisition per bind attempt, not a child per retry. */
export async function startProxyLifecycle(
  options: Record<string, unknown>,
  deps: ProxyLifecycleDependencies = {},
): Promise<ProxyLifecycleState> {
  if (options.ccProxyRoot === undefined) return "off";
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const report = async (code: string, message: string) => {
    warn(message);
    if (deps.context) reportProblem({ code, message });
  };
  if (ownership.invalidOverride && !ownership.overrideWarned) {
    ownership.overrideWarned = true;
    await report(
      "cc-proxy.owner_override",
      "cc-proxy: invalid OPENCODE_IMPROVED_CC_PROXY_OWNER; expected 1, 0 or external; using automatic role detection",
    );
  }
  if (ownership.role === "unclassified" && !ownership.argvWarned) {
    ownership.argvWarned = true;
    await report(
      "cc-proxy.argv",
      "cc-proxy: unrecognized OpenCode argv; set OPENCODE_IMPROVED_CC_PROXY_OWNER=1 on the server",
    );
  }
  if (!ownership.enabled && !ownership.external) return "off";
  if (pluginService().closed) return "failed";
  try {
    if (typeof options.ccProxyRoot !== "string" || !isAbsolute(options.ccProxyRoot))
      throw new Error();
    assertIsolatedRoot(options.ccProxyRoot);
  } catch {
    await report("cc-proxy.activation", "cc-proxy: activation failed; invalid ccProxyRoot");
    return "failed";
  }
  const root = resolve(options.ccProxyRoot);
  // A remote pool host launches Claude straight at the pool host and owns nothing here.
  if (remotePoolOf(root)) return "off";
  const existing = globals[slot];
  if (existing) {
    if (existing.root !== root && !existing.warned) {
      existing.warned = true;
      console.warn("cc-proxy: root changed; the active proxy is retained until process shutdown");
    }
    return existing.status === "started" ? "started" : existing.ready;
  }
  if (ownership.external) return startExternal(root, options);
  const first = Promise.withResolvers<ProxyLifecycleState>();
  const state: Owner = { root, status: "failed", ready: first.promise };
  globals[slot] = state;
  const scope = pluginService().child();
  const acquire = scopedPromise(async (signal) => {
    const start = deps.start ?? (await import("cc-proxy")).startApp;
    signal.throwIfAborted();
    return start({
      paths: resolvePaths(root),
      backgroundModels: true,
      // Budgets the images of every upstream Messages request, local or from a remote client.
      fetch: imageBudgetFetch(),
      onBackgroundFailure: reportFiberFailure,
      // A flapping account repeats one message: keep it from evicting the bounded problem log.
      onProblem: (code, message) => {
        if (deps.context) reportProblemOnce({ code, message }, AUTH_PROBLEM_QUIET_MS);
      },
    });
  });
  const release = (instance: Awaited<ReturnType<typeof startApp>>) =>
    Effect.promise(() => instance.stop());
  const retryable = (failure: unknown) => isBindFailure(failure) || isStateBusy(failure);
  let failures = 0;
  // One fiber, one scoped acquisition per attempt: a failed attempt has released everything it
  // acquired before the schedule waits and tries again.
  scope.fork(
    Effect.scoped(
      Effect.gen(function* () {
        const app = yield* Effect.acquireRelease(acquire, release);
        if (scope.closed) {
          first.resolve("failed");
          return;
        }
        state.url = `http://127.0.0.1:${app.port}`;
        state.pool = app.pool;
        state.status = "started";
        poolChanged();
        if (failures) (deps.recovered ?? (() => console.info("cc-proxy: activation recovered")))();
        first.resolve("started");
        yield* Effect.never;
      }),
    ).pipe(
      Effect.tapCause((cause) =>
        Effect.promise(async () => {
          if (Cause.hasInterruptsOnly(cause) || scope.closed) return;
          state.status = "failed";
          state.pool = undefined;
          poolChanged();
          const failure = Cause.squash(cause);
          const retry = retryable(failure);
          if (failures++ === 0 || !retry) {
            let message =
              "cc-proxy: activation failed; retry stopped; continuing without an owned proxy";
            if (failure instanceof LoopbackBindError) message = failure.message;
            else if (retry) message = "cc-proxy: activation temporarily unavailable; retrying";
            await report(isBindFailure(failure) ? "cc-proxy.bind" : "cc-proxy.activation", message);
          }
          first.resolve("failed");
        }),
      ),
      // Only a lost race for the address or a busy database is retried, and only while open.
      Effect.retry({
        schedule: activationBackoff(deps.retryMs),
        while: (failure) => !scope.closed && retryable(failure),
      }),
      // The failure that ended the retries is reported above; it is not a failure of this fiber.
      Effect.ignore,
      Effect.ensuring(
        Effect.sync(() => {
          first.resolve("failed");
        }),
      ),
      unrefTimers,
    ),
  );
  return state.ready;
}
