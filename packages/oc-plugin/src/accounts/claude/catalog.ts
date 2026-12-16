import type { Plugin } from "@opencode/plugin";
import { Effect, Schedule } from "effect";
import { locked } from "../../runtime/locks";
import { scopedPromise } from "../../runtime/promise";
import { unrefTimers } from "cc-proxy/control";
import { takeMissedLaunch } from "./wrapper";
import { problemTransition, type Diagnostic } from "../../runtime/diagnostics";

// OpenCode's claude-agent provider (2.2.6, still on 2.4.4) learns context windows only from its full
// probe, which runs when its saved model list is empty at startup or when the claude-agent credential
// switches. A chat's own startup report replaces the list but keeps only windows learned for the same
// ID. A list saved before every probe went through cc-proxy (Claude Code's built-in aliases), or a
// model that cc-proxy added later, would keep OpenCode's 200k default until something switches the
// credential. Checked on 2.4.4 in the isolated harness: without this check a restart with a new
// cc-proxy picker kept the saved 200k aliases for 70 s and never listed the new model.
const VERIFIED = "claude.catalog.v1";
const DEFAULT_CONTEXT = 200_000;
const SETTLE_MS = 60_000;
const SETTLE_POLL_MS = 250;

type Catalog = [id: string, context: number][];

async function listed(ctx: Plugin.Context): Promise<Catalog> {
  const { data } = await ctx.model.list();
  return data
    .filter((model) => model.providerID === "claude-agent" && model.status !== "deprecated")
    .map((model): Catalog[number] => [model.id, model.limit.context])
    .sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Reads every 250 ms until `done` accepts the result or one minute from the call has
 * passed, and returns the last result. The read that crosses the deadline still counts, so the
 * deadline is checked after each read rather than raced against it. Aborting `signal` interrupts
 * the wait at once and settles only after a read or `done` already started has finished.
 */
async function settle<A>(
  read: () => Promise<A>,
  signal: AbortSignal,
  done: (value: A) => boolean | Promise<boolean>,
): Promise<A> {
  const end = Date.now() + SETTLE_MS;
  const poll = Effect.gen(function* () {
    const value = yield* scopedPromise(read);
    const accepted = yield* scopedPromise(async () => done(value));
    return { value, finished: accepted || Date.now() >= end };
  });
  try {
    const last = await Effect.runPromise(
      unrefTimers(
        poll.pipe(
          Effect.repeat({
            schedule: Schedule.spaced(SETTLE_POLL_MS),
            until: ({ finished }) => finished,
          }),
        ),
      ),
      { signal },
    );
    return last.value;
  } catch (error) {
    // A cancelled wait is the caller's own cancellation, whatever interrupted it.
    signal.throwIfAborted();
    throw error;
  }
}

export async function connectClaudeWhenReady(ctx: Plugin.Context, signal: AbortSignal) {
  if (await ctx.integration.connection.active("claude-agent")) return;
  // Plugin setup runs before OpenCode publishes the complete catalog. Wait outside
  // setup and the connection lock so neither can block the catalog's publication.
  const ready = await settle(
    async () => (await ctx.integration.list()).data.some((item) => item.id === "claude-agent"),
    signal,
    Boolean,
  );
  if (!ready) throw new Error("Claude Agent integration did not load");
  await locked("claude:connection", async () => {
    signal.throwIfAborted();
    if (await ctx.integration.connection.active("claude-agent")) return;
    signal.throwIfAborted();
    await ctx.integration.connect.external({
      integrationID: "claude-agent",
      methodID: "claude-login",
    });
  });
}

// OpenCode records a failed Claude check as a problem on the active connection.
async function failed(ctx: Plugin.Context) {
  const active = await ctx.integration.connection.active("claude-agent");
  if (active?.type !== "credential") return false;
  const { data } = await ctx.integration.get({ integrationID: "claude-agent" });
  return data.connections.some(
    (connection) =>
      connection.type === "credential" &&
      connection.id === active.id &&
      connection.status !== undefined,
  );
}

// The switch is OpenCode's own "check Claude again" path. Two external connections alternate, so
// repeated checks reuse a spare connection instead of adding one each time.
async function switchConnection(
  ctx: Plugin.Context,
  signal: AbortSignal,
  /** Called with true just before the native mutation starts, false if that mutation failed. */
  record: (started: boolean) => void,
) {
  await locked("claude:connection", async () => {
    signal.throwIfAborted();
    const active = await ctx.integration.connection.active("claude-agent");
    const spare =
      active?.type === "credential"
        ? (await ctx.integration.get({ integrationID: "claude-agent" })).data.connections.find(
            (connection) =>
              connection.type === "credential" &&
              connection.method === "external" &&
              connection.id !== active.id,
          )
        : undefined;
    // The reads above awaited: a Location that closed meanwhile must not activate or add a connection.
    signal.throwIfAborted();
    record(true);
    try {
      if (spare?.type === "credential") await ctx.credential.activate({ credentialID: spare.id });
      else
        await ctx.integration.connect.external({
          integrationID: "claude-agent",
          methodID: "claude-login",
        });
    } catch (error) {
      // Not evidence of a switch: a Location that takes over may try it once more.
      record(false);
      throw error;
    }
  });
}

type Unverified = "native_probe_failed" | "catalog_unverified";

const fingerprint = (catalog: Catalog) => JSON.stringify(catalog);

/** What the saved list says: the outcome already, or the fingerprint to switch the connection from. */
async function inspect(
  ctx: Plugin.Context,
  signal: AbortSignal,
): Promise<{ outcome: true | Unverified } | { baseline: string }> {
  const first = await listed(ctx);
  // An empty list means OpenCode's own probe is due; it now launches through cc-proxy.
  const before = first.length
    ? first
    : await settle(
        () => listed(ctx),
        signal,
        async (catalog) => catalog.length > 0 || (await failed(ctx)),
      );
  if (!before.length) {
    // Only a probe that ran without setup's ccProxyPath can do better now. Any other failure, such
    // as a missing or failing cc-proxy, would fail again; the next start probes the empty list.
    if (!(await failed(ctx))) return { outcome: "catalog_unverified" };
    if (!takeMissedLaunch()) return { outcome: "native_probe_failed" };
  } else if (!first.length) {
    // A chat can populate the list before this observer sees the first probe. Native fills
    // missing windows with the default; a nonempty list alone does not prove a probe ran.
    if (before.every(([, context]) => context !== DEFAULT_CONTEXT)) {
      signal.throwIfAborted();
      await ctx.storage.set(VERIFIED, fingerprint(before));
      return { outcome: true };
    }
  } else if ((await ctx.storage.get(VERIFIED)) === fingerprint(before)) return { outcome: true };
  return { baseline: fingerprint(before) };
}

async function verify(
  ctx: Plugin.Context,
  signal: AbortSignal,
  state: State,
): Promise<true | Unverified> {
  // A Location that closed after starting the switch left it in `state.switched`: the connection
  // was switched once for this process's check, so observe what the probe learned, never redo it.
  let baseline = state.switched?.before;
  if (baseline === undefined) {
    const inspected = await inspect(ctx, signal);
    if ("outcome" in inspected) return inspected.outcome;
    const from = (baseline = inspected.baseline);
    signal.throwIfAborted();
    await switchConnection(ctx, signal, (started) => {
      state.switched = started ? { before: from } : undefined;
    });
  }
  const after = await settle(
    () => listed(ctx),
    signal,
    (catalog) => catalog.length > 0 && fingerprint(catalog) !== baseline,
  );
  // An unchanged list is recorded only when every window is learned, so a failed check retries.
  if (
    after.length > 0 &&
    (fingerprint(after) !== baseline || after.every(([, context]) => context !== DEFAULT_CONTEXT))
  ) {
    signal.throwIfAborted();
    await ctx.storage.set(VERIFIED, fingerprint(after));
    return true;
  }
  return (await failed(ctx)) ? "native_probe_failed" : "catalog_unverified";
}

const key = Symbol.for("opencode-improved.claude-catalog.v1");
/** Failed observations of a switch's probe before the check gives up as unverified. */
const MAX_OBSERVE_FAILURES = 3;

interface State {
  done: boolean;
  running?: Promise<void>;
  /** Checks that stopped before recording an outcome, i.e. their Location closed first. */
  cancelled?: number;
  /**
   * The native connection switch was started, from this catalog fingerprint, and no outcome
   * (verified or unverified) was recorded yet. It is the process's one switch for this check, kept
   * through closed Locations and through failures after it: whoever checks next resumes after it,
   * observing the probe it started. `failures` counts those failed observations.
   */
  switched?: { before: string; failures?: number };
  observation?: Unverified;
  ctx?: Plugin.Context;
  transition?: ReturnType<typeof problemTransition>;
}
const globals = globalThis as typeof globalThis & { [key]?: State };

/** Resolves when `owner` settles or `signal` aborts, whichever is first, and never rejects. */
async function settledOrAborted(owner: Promise<void>, signal: AbortSignal) {
  let onAbort = () => {};
  const aborted = new Promise<void>((resolve) => {
    onAbort = resolve;
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([owner.catch(() => {}), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Another Location owns the running check. Wait for it, so this Location's own closing has
 * nothing to join, and take the check over if its owner closed before recording an outcome:
 * otherwise a Location that is still open would be left with no check at all.
 */
async function awaitOwner(
  owner: Promise<void>,
  ctx: Plugin.Context,
  signal: AbortSignal,
  options: { diagnostic?: (entry: Diagnostic) => void },
) {
  const state = globals[key]!;
  const cancelled = state.cancelled ?? 0;
  await settledOrAborted(owner, signal);
  if (signal.aborted || state.done || (state.cancelled ?? 0) === cancelled) return;
  await verifyClaudeCatalog(ctx, signal, options);
}

/**
 * Has OpenCode probe Claude again through cc-proxy when its saved list is not one this plugin saw
 * a probe produce. Checks the connection once per process; subsequent failed-check observations
 * are read-only, so Location activation cannot amplify failed native probes.
 *
 * The returned promise settles when this call's check has stopped, and after `signal` aborts no
 * further connection or storage mutation starts, so the owner can join it before releasing the
 * Location. A finished check settles at once. A call made while another Location's check runs
 * waits for it and runs the check itself only if that one was cancelled before it recorded an
 * outcome; its own `signal` ends that wait without waiting for the other Location.
 */
export function verifyClaudeCatalog(
  ctx: Plugin.Context,
  signal: AbortSignal,
  options: { diagnostic?: (entry: Diagnostic) => void } = {},
): Promise<void> {
  const state = (globals[key] ??= { done: false });
  if (state.done) return Promise.resolve();
  if (state.running) return awaitOwner(state.running, ctx, signal, options);
  state.ctx = ctx;
  state.transition ??= problemTransition(() => state.ctx, {
    code: "claude.catalog",
    message: "Claude model catalog verification failed",
    diagnostic: options.diagnostic,
  });
  const running = (state.running = (async () => {
    // Stays true until this run records an outcome or a failure: a run that stopped because its
    // Location closed leaves the check for another Location to take over.
    let stopped = true;
    try {
      let outcome: true | Unverified;
      if (state.observation) {
        const catalog = await listed(ctx);
        outcome =
          catalog.length > 0 &&
          catalog.every(([, context]) => context !== DEFAULT_CONTEXT) &&
          !(await failed(ctx))
            ? true
            : state.observation;
      } else outcome = await verify(ctx, signal, state);
      signal.throwIfAborted();
      if (outcome === true) {
        await state.transition!.recovered();
        state.done = true;
      } else {
        state.observation = outcome;
        // Recorded: later checks only observe, and the switch that led here is behind us.
        state.switched = undefined;
        await state.transition!.failed("catalog", undefined, outcome);
      }
      state.switched = undefined;
      stopped = false;
    } catch (error) {
      if (!signal.aborted) {
        await state.transition!.failed("catalog", error, giveUpAfter(state));
        stopped = false;
      }
    } finally {
      if (stopped) state.cancelled = (state.cancelled ?? 0) + 1;
      state.running = undefined;
      state.ctx = undefined;
    }
  })());
  return running;
}

/**
 * A failure after the switch is not an outcome: the switch stays recorded so the next check
 * observes its probe instead of switching again. Observations that keep failing end as unverified,
 * so the check cannot be held in "observe" forever. Returns the fixed reason when it gave up.
 */
function giveUpAfter(state: State): Unverified | undefined {
  const switched = state.switched;
  if (!switched) return;
  switched.failures = (switched.failures ?? 0) + 1;
  if (switched.failures < MAX_OBSERVE_FAILURES) return;
  state.observation = "catalog_unverified";
  state.switched = undefined;
  return state.observation;
}
