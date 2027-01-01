import type { Plugin } from "@opencode/plugin";
import { PoolChain, PoolPointer } from "#aot/src/accounts/claude/claude.schema.js";
import type { AutomationInfo, SessionInfo, SessionMessageInfo } from "@opencode/client";
import { mkdir } from "node:fs/promises";
import { OwnServiceError, ownService, type OwnServiceClient } from "../../runtime/own-service";
import { pluginService } from "../../runtime/service";
import { scanEntries } from "../../delegation/storage-scan";
import { controlFolder } from "../../shared/control-folder";
import { isRecord as object } from "../../shared/record";
import { serviceSubscription } from "../../runtime/subscription";
import { locked } from "../../runtime/locks";
import { publishDelegationChange } from "../../delegation/changes";
import { automationsDisabled } from "../../delegation/automations";
import { diagnosticReason, reportProblem } from "../../runtime/problems";
import { isNewWorkInput } from "../../runtime/input-provenance";
import { closeClaudeTransport } from "./wrapper";
import { POOL_RESUME_MAX_ATTEMPTS, poolResumeAt, poolRetryDelay } from "./quota-delay";
import { isOwnedPoolResume as owned, POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "./pool-resume";

const prefix = "claude/auto-resume/";
const chainPrefix = "claude/auto-resume-chain/";
// cc-proxy reports rounded seconds; launching Claude and receiving the refusal can add a few more.
const resetDriftMs = 5_000;
interface Pointer {
  scheduleID: string;
  inputID: string;
  busyAt: number;
  wakeID?: string;
  cancelled?: boolean;
  released?: boolean;
  processID?: string;
  createdAt?: number;
  generation?: string;
  attempt?: number;
}
interface Chain {
  generation: string;
  attempts: number;
  lastInputID?: string;
  lastBusyAt?: number;
  lastOwnedWakeID?: string;
  lastOwnedBusyAt?: number;
}
interface Event {
  type: string;
  created: number;
  reason?: string;
}
function isEvent(value: unknown): value is Event {
  return (
    object(value) &&
    typeof value.type === "string" &&
    typeof value.created === "number" &&
    (value.reason === undefined || typeof value.reason === "string")
  );
}
class SchedulingError extends Error {
  constructor(
    readonly stage: string,
    readonly reason: string,
  ) {
    super("Claude auto-resume could not be scheduled");
  }
}
/** The stored pointer as written; its optional fields pass through unchecked. */
async function load(ctx: Plugin.Context, sessionID: string): Promise<Pointer | undefined> {
  const value: unknown = await ctx.storage.get(prefix + sessionID);
  return PoolPointer.allows(value) ? value : undefined;
}
export async function loadChain(
  ctx: Plugin.Context,
  sessionID: string,
): Promise<Chain | undefined> {
  const value = await ctx.storage.get(chainPrefix + sessionID);
  return PoolChain.allows(value) ? value : undefined;
}
const missing = (error: unknown) =>
  object(error) &&
  [
    "Automation.NotFoundError",
    "Session.NotFoundError",
    "AutomationNotFoundError",
    "SessionNotFoundError",
  ].includes(String(error._tag));
function nativeWake(metadata: Record<string, unknown> | undefined) {
  const wake = metadata?.automation;
  if (object(wake) && typeof wake.id === "string") return { id: wake.id, name: wake.name };
  return undefined;
}
/**
 * The input that started the latest execution: the latest prompt, or a newer automation wake. OpenCode 2.6.0 delivers
 * an automation's prompt as a synthetic message (`metadata.source: "automation"`), which runs no prompt hook.
 */
async function latestInput(client: OwnServiceClient, sessionID: string) {
  const query = { sessionID, type: "user", order: "desc", limit: 1 } as const;
  const [prompt] = (await client.session.message.list(query)).data;
  let cursor: string | undefined;
  do {
    const page = await client.session.message.list({
      sessionID,
      type: "synthetic",
      limit: 32,
      ...(cursor ? { cursor } : { order: "desc" }),
    });
    for (const message of page.data) {
      if (prompt && message.time.created < prompt.time.created) return prompt;
      if (message.metadata?.source === "automation") return message;
    }
    if (!page.data.length || page.cursor.next === cursor) break;
    cursor = page.cursor.next ?? undefined;
  } while (cursor);
  return prompt;
}
async function automations(ctx: Plugin.Context, sessionID: string) {
  const rows = await ctx.experimental.automation.list({ sessionID });
  return rows.filter((row) => owned(row, sessionID));
}
async function get(client: OwnServiceClient, id: string, signal?: AbortSignal) {
  return client.experimental.automation.get({ automationID: id }, { signal }).catch((error) => {
    if (missing(error)) return undefined;
    throw error;
  });
}
async function remove(ctx: Plugin.Context, id: string) {
  await ctx.experimental.automation.delete({ automationID: id }).catch((error) => {
    if (!missing(error)) throw error;
  });
}

async function cancelledWake(
  ctx: Plugin.Context,
  client: OwnServiceClient,
  session: SessionInfo,
  input: SessionMessageInfo,
  saved?: Pointer,
) {
  const wake = nativeWake(input.metadata);
  if (wake?.name !== POOL_RESUME_NAME) return false;
  // A cancelled late create can still admit one native turn. Its
  // prompt hook removes ownership; another refusal must not re-arm it.
  if (saved?.cancelled || saved?.released) return true;
  if (saved && wake.id === saved.scheduleID) {
    const row = await get(client, saved.scheduleID);
    return !row || !owned(row, session.id);
  }
  // A later synthetic execution can retain the last native user-type wake. It
  // spends the same chain budget, but must not be confused with an unowned late
  // wake. Only a durable owned-input proof can authorize that new execution.
  if (saved?.inputID === input.id && saved.busyAt !== session.time.busy) return false;
  const chain = await loadChain(ctx, session.id);
  return chain?.lastOwnedWakeID !== input.id || chain.lastOwnedBusyAt === session.time.busy;
}

function retainsDeadline(saved: Pointer, inputID: string, busyAt: number) {
  return (
    !saved.scheduleID || (saved.inputID === inputID && !saved.wakeID && saved.busyAt === busyAt)
  );
}

/** Native automation is the timing authority; storage contains only an ownership/input pointer. */
export async function pendingPoolResume(
  ctx: Plugin.Context,
  sessionID: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const saved = await load(ctx, sessionID);
  if (!saved || saved.cancelled || saved.released) return undefined;
  if (!saved.scheduleID) return { scheduleID: "" }; // Ambiguous admission is not terminal proof.
  const row = await get(await ownService(), saved.scheduleID, signal).catch((error) => {
    if (automationsDisabled(error)) return undefined;
    throw error;
  });
  signal?.throwIfAborted();
  return row && owned(row, sessionID) && (row.status === "active" || saved.wakeID !== undefined)
    ? { scheduleID: row.id, nextDueAt: row.nextDueAt }
    : undefined;
}

/** Cheap storage-only archive guard, including the pre-native-row admission window. */
export async function hasPoolRecovery(ctx: Plugin.Context, sessionID: string) {
  const saved = await load(ctx, sessionID);
  return saved !== undefined && !saved.cancelled && !saved.released;
}

/** For failed/interrupted cleanup which separately checks active native automations. */
export async function hasPendingPoolAdmission(ctx: Plugin.Context, sessionID: string) {
  const saved = await load(ctx, sessionID);
  return saved !== undefined && !saved.scheduleID && !saved.cancelled && !saved.released;
}

async function save(ctx: Plugin.Context, sessionID: string, value: Pointer) {
  await ctx.storage.set(prefix + sessionID, { ...value });
}

async function release(ctx: Plugin.Context, sessionID: string, saved: Pointer) {
  // Persist the released state before publishing. A failed emit/removal remains
  // replayable on reconciliation, but can no longer hold terminal proof.
  await save(ctx, sessionID, { ...saved, released: true });
  await publishDelegationChange(ctx, sessionID);
  await ctx.storage.remove(prefix + sessionID);
}

async function retireOthers(ctx: Plugin.Context, sessionID: string, keep?: string) {
  for (const row of await automations(ctx, sessionID))
    if (row.id !== keep && (row.status === "active" || row.status === "done"))
      await remove(ctx, row.id);
}

async function cancel(ctx: Plugin.Context, client: OwnServiceClient, sessionID: string) {
  const saved = await load(ctx, sessionID);
  if (!saved) return;
  // Retain a tombstone if admission may have started. An empty read is not proof
  // that it cannot still commit or authorize another create.
  await save(ctx, sessionID, { ...saved, cancelled: true });
  let found = false;
  const rows = await automations(ctx, sessionID).catch(async (error) => {
    if (missing(error)) {
      // Automations are independent of their creator's lifecycle. The owner-filtered
      // list requires an existing session, but old rows retain its ID after deletion.
      if (saved.scheduleID) {
        const row = await get(client, saved.scheduleID);
        return row && owned(row, sessionID) ? [row] : [];
      }
      return (await ctx.experimental.automation.list()).filter((row) => owned(row, sessionID));
    }
    // The native scheduler cannot fire while disabled. Keep durable cancellation so
    // config re-enablement can delete the row, without blocking manual conversation.
    if (automationsDisabled(error)) return undefined;
    throw error;
  });
  if (!rows) return;
  for (const row of rows) {
    found = true;
    await remove(ctx, row.id);
  }
  if (saved.scheduleID || found || (saved.processID !== undefined && saved.processID !== processID))
    await release(ctx, sessionID, saved);
}

async function reserve(
  ctx: Plugin.Context,
  sessionID: string,
  inputID: string,
  busyAt: number,
  saved?: Pointer,
) {
  const chain = (await loadChain(ctx, sessionID)) ?? {
    generation: saved?.generation ?? inputID,
    attempts: saved?.attempt ?? 0,
  };
  if (chain.lastInputID === inputID && chain.lastBusyAt === busyAt) return chain;
  if (chain.attempts >= POOL_RESUME_MAX_ATTEMPTS) return undefined;
  const next: Chain = {
    ...chain,
    attempts: chain.attempts + 1,
    lastInputID: inputID,
    lastBusyAt: busyAt,
  };
  if (saved?.wakeID === inputID && saved.generation === chain.generation) {
    next.lastOwnedWakeID = inputID;
    next.lastOwnedBusyAt = busyAt;
  }
  await ctx.storage.set(chainPrefix + sessionID, { ...next });
  return next;
}

async function rememberWake(
  ctx: Plugin.Context,
  sessionID: string,
  saved: Pointer,
  busyAt: number,
) {
  const chain = await loadChain(ctx, sessionID);
  if (chain && saved.wakeID && chain.generation === saved.generation)
    await ctx.storage.set(chainPrefix + sessionID, {
      ...chain,
      lastOwnedWakeID: saved.wakeID,
      lastOwnedBusyAt: busyAt,
    });
}

function candidate(rows: AutomationInfo[], saved: Pointer) {
  return rows
    .filter(
      (row) =>
        (row.status === "active" || row.status === "done") &&
        row.time.created >= (saved.createdAt ?? 0),
    )
    .sort((a, b) => b.time.created - a.time.created)[0];
}

async function createRecovery(ctx: Plugin.Context, sessionID: string, intent: Pointer, at: number) {
  await save(ctx, sessionID, intent);
  let row: AutomationInfo;
  try {
    row = await ctx.experimental.automation.create({
      sessionID,
      name: POOL_RESUME_NAME,
      trigger: { type: "at", at: new Date(at).toISOString() },
      action: { type: "prompt", prompt: POOL_RESUME_PROMPT, to: { session: sessionID } },
    });
  } catch (error) {
    const tag = object(error) ? error._tag : undefined;
    const disabled = automationsDisabled(error);
    if (
      disabled ||
      tag === "Permission.BlockedError" ||
      tag === "Permission.CorrectedError" ||
      tag === "Permission.DeclinedError"
    ) {
      // Native authorization precedes insertion; there is no row to reconcile.
      await release(ctx, sessionID, intent);
      if (!disabled) throw error;
      return;
    }
    const recovered = candidate(await automations(ctx, sessionID), intent);
    if (!recovered) {
      // These domain failures occur before insertion. An unknown failure (including
      // interruption) may still be post-commit, so it cannot release the intent.
      if (missing(error) || tag === "Automation.InvalidError")
        await release(ctx, sessionID, intent);
      throw error;
    }
    row = recovered;
  }
  // The successor is durable before pruning its predecessor. Restart can adopt
  // an ambiguous current-generation row and repeat this exact-owned cleanup.
  await save(ctx, sessionID, { ...intent, scheduleID: row.id });
  await retireOthers(ctx, sessionID, row.id);
}

async function retainRecovery(
  ctx: Plugin.Context,
  client: OwnServiceClient,
  sessionID: string,
  inputID: string,
  busyAt: number,
  saved: Pointer,
  active: AutomationInfo[],
  at: number | null,
) {
  const pending = active.find((row) => row.id === saved.scheduleID);
  // Duplicate failure hooks retain the first deadline, including an admission still in flight.
  if (retainsDeadline(saved, inputID, busyAt)) {
    if (saved.cancelled) {
      await cancel(ctx, client, sessionID);
      return true;
    }
    const retained = pending ?? active[0];
    if (!retained) return true;
    await save(ctx, sessionID, { ...saved, scheduleID: retained.id });
    for (const row of active) if (row.id !== retained.id) await remove(ctx, row.id);
    return true;
  }
  if (
    saved.inputID !== inputID ||
    saved.cancelled ||
    saved.released ||
    saved.wakeID ||
    pending?.nextDueAt == null ||
    at === null ||
    Math.abs(pending.nextDueAt - at) > resetDriftMs
  )
    return false;
  // Native background results can wake a parked session before the reset. If they hit the
  // same limit, keep the existing wake and attach it to this execution.
  await save(ctx, sessionID, { ...saved, busyAt });
  return true;
}

async function schedule(ctx: Plugin.Context, sessionID: string, failure: unknown) {
  const wait = poolRetryDelay(failure);
  if (wait === null) return;
  let stage = "lifecycle_subscription";
  try {
    await watch();
    return await locked(`claude/auto-resume/${sessionID}`, async () => {
      stage = "own_service";
      const client = await ownService();
      stage = "session_read";
      const session = await client.session.get({ sessionID });
      if (
        session.time.archived !== undefined ||
        session.model?.providerID !== "claude-agent" ||
        session.time.busy === undefined
      )
        return;
      stage = "input_read";
      const input = await latestInput(client, sessionID);
      if (!input) return;
      stage = "pointer_read";
      const saved = await load(ctx, sessionID);
      stage = "schedule_read";
      if (await cancelledWake(ctx, client, session, input, saved)) return;
      stage = "schedule_list";
      const active = await automations(ctx, sessionID)
        .then((rows) => rows.filter((row) => row.status === "active"))
        .catch((error) => {
          if (automationsDisabled(error)) return undefined;
          throw error;
        });
      if (!active) return;
      const at = poolResumeAt(sessionID, Date.now(), wait);
      if (
        saved &&
        (await retainRecovery(
          ctx,
          client,
          sessionID,
          input.id,
          session.time.busy,
          saved,
          active,
          at,
        ))
      )
        return;
      if (at === null) return;
      stage = "chain_reserve";
      const chain = await reserve(ctx, sessionID, input.id, session.time.busy, saved);
      if (!chain) {
        await retireOthers(ctx, sessionID);
        if (saved) await release(ctx, sessionID, saved);
        return;
      }
      stage = "schedule_create";
      await createRecovery(
        ctx,
        sessionID,
        {
          scheduleID: "",
          inputID: input.id,
          busyAt: session.time.busy,
          processID,
          createdAt: Date.now(),
          generation: chain.generation,
          attempt: chain.attempts,
        },
        at,
      );
    });
  } catch (cause) {
    throw new SchedulingError(
      stage,
      cause instanceof OwnServiceError ? cause.code : diagnosticReason(cause),
    );
  }
}

function superseded(
  saved: Pointer,
  row: AutomationInfo,
  busyAt: number | undefined,
  settled: boolean,
  event?: Event,
) {
  if (
    event &&
    event.created >= row.time.created &&
    event.type === "session.execution.interrupted" &&
    event.reason !== "shutdown"
  )
    return true;
  // A repeat refusal can renew ownership in the retry hook; wait for the synthetic execution's result.
  return settled && !saved.wakeID && busyAt !== saved.busyAt;
}

async function reconcileExecution(
  ctx: Plugin.Context,
  client: OwnServiceClient,
  session: SessionInfo,
  saved: Pointer,
  row: AutomationInfo,
  event?: Event,
) {
  const sessionID = session.id;
  // A fired wake waits in the inbox before it is a message, and its row is already done. Read in that order, so
  // the move from one to the other cannot hide it: dropping the recovery then would leave the wake unowned, and
  // another refusal would schedule nothing.
  const waiting = (await client.session.inbox.list({ sessionID })).find(
    (item) => item.type === "synthetic" && nativeWake(item.payload.metadata)?.id === row.id,
  );
  const input = await latestInput(client, sessionID);
  const wakeID =
    waiting?.id ?? (nativeWake(input?.metadata)?.id === row.id ? input?.id : undefined);
  if (input && ![saved.inputID, saved.wakeID, wakeID].includes(input.id))
    return cancel(ctx, client, sessionID);
  if (wakeID && saved.wakeID !== wakeID) {
    saved.wakeID = wakeID;
    await save(ctx, sessionID, saved);
  }
  const settled =
    session.time.idle !== undefined &&
    session.time.busy !== undefined &&
    session.time.idle >= session.time.busy;
  if (superseded(saved, row, session.time.busy, settled, event))
    return cancel(ctx, client, sessionID);
  if (saved.wakeID && settled && session.time.busy !== saved.busyAt) {
    // Native owns local idle reports, including recovery, except for quiet automation run children.
    await rememberWake(ctx, sessionID, saved, session.time.busy!);
    await remove(ctx, row.id);
    await release(ctx, sessionID, saved);
  } else if (row.status !== "active" && !saved.wakeID) {
    await remove(ctx, row.id);
    await release(ctx, sessionID, saved);
  }
}

async function reconcileOne(ctx: Plugin.Context, sessionID: string, event?: Event) {
  await locked(`claude/auto-resume/${sessionID}`, async () => {
    const saved = await load(ctx, sessionID);
    if (!saved) return;
    if (saved.released) return release(ctx, sessionID, saved);
    const client = await ownService();
    const session = await client.session.get({ sessionID }).catch((error) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (!session || session.time.archived !== undefined || saved.cancelled)
      return cancel(ctx, client, sessionID);
    const row = saved.scheduleID
      ? await get(client, saved.scheduleID)
      : candidate(await automations(ctx, sessionID), saved);
    if (!row || !owned(row, sessionID)) {
      if (saved.scheduleID || (saved.processID !== undefined && saved.processID !== processID)) {
        await retireOthers(ctx, sessionID);
        await release(ctx, sessionID, saved);
      } else if (saved.processID === undefined) await save(ctx, sessionID, { ...saved, processID });
      return;
    }
    if (!saved.scheduleID) {
      saved.scheduleID = row.id;
      await save(ctx, sessionID, saved);
    }
    await retireOthers(ctx, sessionID, row.id);
    await reconcileExecution(ctx, client, session, saved, row, event);
  }).catch(async (error) => {
    // A Location with schedules disabled is deferred, not a failed event stream.
    // Unexpected failures retain intent, but must reach the subscription retry
    // owner after the scan has given every other entry a chance to reconcile.
    if (automationsDisabled(error)) return;
    reportProblem({
      code: "cc-proxy.auto_resume_reconcile",
      message: `Claude recovery reconciliation deferred (reason=${diagnosticReason(error)})`,
    });
    throw error;
  });
}

const sharedKey = Symbol.for("opencode-improved.claude.auto-resume.v1");
const globals = globalThis as typeof globalThis & {
  [sharedKey]?: { ready?: Promise<void>; processID?: string };
};
const shared = (globals[sharedKey] ??= {});
const processID = (shared.processID ??= crypto.randomUUID());
async function watch() {
  const directory = controlFolder();
  shared.ready ??= serviceSubscription(
    pluginService(),
    async (signal, subscription) => {
      const client = await ownService();
      const call = (sessionID?: string, event?: Event) =>
        client.rpc.call(
          {
            rpcID: "opencode-improved",
            method: "claude.auto_resume.reconcile",
            input: { ...(sessionID ? { sessionID } : {}), ...(event ? { event } : {}) },
            location: { directory },
          },
          { signal },
        );
      for await (const event of client.event.subscribe({
        types: [
          "session.execution.started",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
          "session.inbox.enqueued",
          "session.archived",
          "session.deleted",
          "config.updated",
        ],
        signal,
      })) {
        if (event.type === "server.connected") {
          subscription.ready();
          await call();
          subscription.reconciled();
        } else if (event.type === "config.updated") {
          await call();
        } else if (typeof event.data.sessionID === "string")
          await call(event.data.sessionID, {
            type: event.type,
            created: Number(event.created),
            reason: typeof event.data.reason === "string" ? event.data.reason : undefined,
          });
      }
    },
    {
      label: "Claude auto-resume lifecycle",
      delay: 1000,
      nextDelay: (ms) => Math.min(ms * 2, 30_000),
      async prepare() {
        await mkdir(directory, { recursive: true });
      },
    },
  ).catch((error) => {
    shared.ready = undefined;
    throw error;
  });
  await shared.ready;
}

export function createClaudeAutoResumeRpc(ctx: Plugin.Context) {
  return {
    methods: {
      "claude.auto_resume.reconcile": {
        input: {
          type: "object",
          properties: {
            sessionID: { type: "string" },
            event: { type: "object", additionalProperties: true },
          },
          additionalProperties: false,
        },
        output: {},
      },
    } as const,
    handlers: {
      async "claude.auto_resume.reconcile"(input: unknown) {
        if (object(input) && typeof input.sessionID === "string")
          await reconcileOne(ctx, input.sessionID, isEvent(input.event) ? input.event : undefined);
        else {
          let failures = 0;
          for await (const entry of scanEntries(ctx, prefix)) {
            try {
              await reconcileOne(ctx, entry.key.slice(prefix.length));
            } catch {
              failures++;
            }
          }
          // Diagnostics above contain sanitized reasons. Propagate only a count,
          // not native error payloads, to trigger the existing retry/backoff owner.
          if (failures)
            throw new Error(`Claude recovery reconciliation deferred for ${failures} sessions`);
        }
        return {};
      },
    },
    async onRegistered() {
      if ((await ctx.storage.scan({ prefix, limit: 1 })).entries.length) await watch();
    },
  };
}

export async function registerClaudeAutoResume(ctx: Plugin.Context) {
  await ctx.session.hook(
    "retry",
    async (event) => {
      if (poolRetryDelay(event.error) === null) return;
      // Native Claude already chooses terminal failure. Add durable future work, not a retry loop.
      await schedule(ctx, event.sessionID, event.error).catch(async (error) => {
        reportProblem({
          code: "cc-proxy.auto_resume",
          message: `Claude usage recovery could not be scheduled (stage=${error instanceof SchedulingError ? error.stage : "unknown"}, reason=${error instanceof SchedulingError ? error.reason : diagnosticReason(error)})`,
        });
      });
      await closeClaudeTransport(event.sessionID);
    },
    { providerID: "claude-agent" },
  );
  const cancelFailed = () =>
    reportProblem({
      code: "cc-proxy.auto_resume_cancel",
      message: "Claude recovery cancellation needs reconciliation",
    });
  await ctx.session.hook("prompt", async (event) => {
    await locked(`claude/auto-resume/${event.sessionID}`, async () => {
      // A parent agent is its child's user: explicit parent-work admissions reset
      // the budget. Internal plugin inputs carry automatic provenance and never do.
      if (isNewWorkInput(event.metadata) && (await loadChain(ctx, event.sessionID)))
        await ctx.storage.set(chainPrefix + event.sessionID, {
          generation: event.messageID,
          attempts: 0,
        });
      if (await load(ctx, event.sessionID)) await cancel(ctx, await ownService(), event.sessionID);
    }).catch(cancelFailed);
  });
  // OpenCode 2.6.0 admits an automation's prompt as synthetic input, which runs no prompt hook.
  // The first step of the execution it starts claims it while it still waits in the inbox:
  // our own wake takes ownership of the execution, any other automation's cancels recovery.
  await ctx.session.hook("experimental.step", async (event) => {
    if (!event.first || !(await load(ctx, event.sessionID))) return;
    await locked(`claude/auto-resume/${event.sessionID}`, async () => {
      const current = await load(ctx, event.sessionID);
      if (!current) return;
      const client = await ownService();
      const input = (await client.session.inbox.list({ sessionID: event.sessionID })).find(
        (item) => item.type === "synthetic" && item.payload.metadata?.source === "automation",
      );
      if (input?.type !== "synthetic") return;
      if (nativeWake(input.payload.metadata)?.id === current.scheduleID)
        await save(ctx, event.sessionID, { ...current, wakeID: input.id });
      else await cancel(ctx, client, event.sessionID);
    }).catch(cancelFailed);
  });
}
