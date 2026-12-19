import type { JsonValue, SessionInfo } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import { ownService, type OwnServiceClient } from "../runtime/own-service.js";
import { locked } from "../runtime/locks.js";
import { isRecord as object } from "../shared/record.js";
import { poolResumeAt, poolRetryDelay } from "../accounts/claude/quota-delay.js";
import { hasPoolRecovery } from "../accounts/claude/auto-resume.js";
import { deleteInboxRow } from "./attention-inbox.js";
import { isNativeError } from "./native-errors.js";
import { json } from "./values.js";

/**
 * A Claude parent woken by a child's usage-limit report runs into the same pool cooldown: every
 * report before the reset costs a parent turn that fails. While the pool reports a cooldown with
 * a reset time, the parent's first step keeps such reports in plugin storage, removes them from
 * the inbox and stops the run before any model call. One native automation at reset + jitter
 * puts them back, and any earlier run of the parent (a user prompt, another input) takes them
 * along. Each step is ordered so a failure leaves the reports in the inbox.
 */
export const POOL_HOLD_NAME = "Subagent reports after the Claude usage limit";
export const POOL_HOLD_PROMPT =
  "[Automatic delivery]\nSubagent reports that arrived during the Claude usage limit follow. This is not a new request from the user.";

interface HeldReport {
  id: string;
  text: string;
  description?: string;
  metadata?: { [key: string]: JsonValue };
}
interface Hold {
  until: number;
  reports: HeldReport[];
  automationID?: string;
}

const holdKey = (parentID: string) => `delegation/pool-hold/${parentID}`;

function isHold(value: unknown): value is Hold {
  return (
    object(value) &&
    typeof value.until === "number" &&
    (value.automationID === undefined || typeof value.automationID === "string") &&
    Array.isArray(value.reports) &&
    value.reports.every(
      (report: unknown) =>
        object(report) &&
        typeof report.id === "string" &&
        typeof report.text === "string" &&
        (report.description === undefined || typeof report.description === "string") &&
        (report.metadata === undefined || object(report.metadata)),
    )
  );
}

export interface PoolHoldDeps {
  ctx: Plugin.Context;
  client: OwnServiceClient;
  now?: () => number;
}

/** The child's retry hook: remember the parent's cooldown when the pool names its reset. */
export async function recordCooldown(
  { ctx, client, now = Date.now }: PoolHoldDeps,
  sessionID: string,
  error: unknown,
) {
  const wait = poolRetryDelay(error);
  if (wait === null) return;
  const { parentID } = await client.session.get({ sessionID });
  if (!parentID) return;
  const until = poolResumeAt(parentID, now(), wait);
  if (until === null) return;
  await locked(holdKey(parentID), async () => {
    const stored = await ctx.storage.get(holdKey(parentID));
    const hold = isHold(stored) ? stored : undefined;
    // A scheduled wake stays: reports of a later child fold into it.
    if (hold?.automationID) return;
    const next: Hold = { until: Math.max(until, hold?.until ?? 0), reports: hold?.reports ?? [] };
    await ctx.storage.set(holdKey(parentID), json(next));
  });
}

type InboxItem = Awaited<ReturnType<OwnServiceClient["session"]["inbox"]["list"]>>[number];
/** A failed child's report. Any other report (a recovered child's included) ends the hold. */
const isFailureReport = (item: InboxItem) =>
  item.type === "synthetic" &&
  item.payload.metadata?.source === "subagent" &&
  item.payload.metadata.state === "error";
const isOwnWake = (item: InboxItem, automationID: string | undefined) => {
  if (!automationID || item.type !== "synthetic") return false;
  const wake = item.payload.metadata?.automation;
  return object(wake) && wake.id === automationID;
};
const claude = (session: SessionInfo) => session.model?.providerID === "claude-agent";
const heldReports = (items: InboxItem[]): HeldReport[] =>
  items.flatMap((item) =>
    item.type === "synthetic"
      ? [
          {
            id: item.id,
            text: item.payload.text,
            ...(item.payload.description !== undefined && {
              description: item.payload.description,
            }),
            ...(item.payload.metadata !== undefined && { metadata: item.payload.metadata }),
          },
        ]
      : [],
  );

/** The parent's first step. Returns whether it held the inbox and stopped the run. */
export async function holdOrRelease(deps: PoolHoldDeps, sessionID: string): Promise<boolean> {
  const { ctx } = deps;
  const key = holdKey(sessionID);
  if (!(await ctx.storage.get(key))) return false;
  return locked(key, async () => {
    const hold = await ctx.storage.get(key);
    if (!isHold(hold)) return false;
    const inbox = await deps.client.session.inbox.list({ sessionID });
    const ownWake = inbox.find((item) => isOwnWake(item, hold.automationID));
    const reports = inbox.filter(isFailureReport);
    const now = (deps.now ?? Date.now)();
    if (
      !ownWake &&
      hold.until > now &&
      reports.length > 0 &&
      reports.length === inbox.length &&
      claude(await deps.client.session.get({ sessionID })) &&
      !(await hasPoolRecovery(ctx, sessionID))
    )
      return hold_(deps, sessionID, hold, reports);
    if (ownWake || hold.reports.length > 0) await release(deps, sessionID, hold, ownWake, inbox);
    else if (hold.until <= now) await ctx.storage.remove(key);
    return false;
  });
}

async function hold_(
  { ctx, client }: PoolHoldDeps,
  sessionID: string,
  hold: Hold,
  reports: InboxItem[],
): Promise<boolean> {
  const key = holdKey(sessionID);
  const held: Hold = { ...hold, reports: [...hold.reports, ...heldReports(reports)] };
  // 1. Durable first: until the store has them, the inbox rows stay.
  try {
    await ctx.storage.set(key, json(held));
  } catch {
    return false;
  }
  // 2. The wake that puts them back.
  let created: string | undefined;
  if (!held.automationID) {
    try {
      const row = await ctx.experimental.automation.create({
        sessionID,
        name: POOL_HOLD_NAME,
        trigger: { type: "at", at: new Date(held.until).toISOString() },
        action: { type: "prompt", prompt: POOL_HOLD_PROMPT, to: { session: sessionID } },
      });
      created = row.id;
      held.automationID = row.id;
      await ctx.storage.set(key, json(held));
    } catch {
      await undo(ctx, key, hold, created);
      return false;
    }
  }
  // 3. Only then leave the inbox, and stop before the model is called.
  const removed: HeldReport[] = [];
  try {
    for (const report of held.reports.slice(hold.reports.length)) {
      await deleteInboxRow(client, sessionID, report.id);
      removed.push(report);
    }
    await client.session.interrupt({ sessionID, resume: false });
    return true;
  } catch {
    // Deliver normally: what left the inbox goes back into this run. When that fails too, the
    // store and the wake keep the reports and the next step releases them.
    const back = await readmit(client, sessionID, removed).then(
      () => true,
      () => false,
    );
    if (back) await undo(ctx, key, hold, created);
    return false;
  }
}

async function undo(ctx: Plugin.Context, key: string, hold: Hold, created: string | undefined) {
  if (created)
    await ctx.experimental.automation.delete({ automationID: created }).catch(() => undefined);
  await ctx.storage.set(key, json(hold)).catch(() => undefined);
}

async function readmit(client: OwnServiceClient, sessionID: string, reports: HeldReport[]) {
  for (const report of reports)
    await client.session
      .synthetic({
        sessionID,
        id: report.id,
        text: report.text,
        ...(report.description !== undefined && { description: report.description }),
        ...(report.metadata !== undefined && { metadata: report.metadata }),
        delivery: "steer",
        resume: false,
      })
      .catch((error: unknown) => {
        // Already back from an earlier attempt.
        if (isNativeError(error, "SessionSyntheticConflictError", "Session.SyntheticConflictError"))
          return;
        throw error;
      });
}

async function release(
  { ctx, client }: PoolHoldDeps,
  sessionID: string,
  hold: Hold,
  ownWake: InboxItem | undefined,
  inbox: InboxItem[],
) {
  const key = holdKey(sessionID);
  // Our wake's own text is only a carrier: the reports take its place in this run.
  if (ownWake) await deleteInboxRow(client, sessionID, ownWake.id);
  // Subagent reports still in the inbox arrived after the held ones. The inbox cannot reorder, so
  // they step out and return behind them, kept in the store meanwhile; a child's completion
  // must not come before its own earlier failure.
  const later =
    hold.reports.length > 0
      ? heldReports(
          inbox.filter(
            (item) =>
              item.type === "synthetic" &&
              item.id !== ownWake?.id &&
              item.payload.metadata?.source === "subagent",
          ),
        )
      : [];
  const reports = [...hold.reports, ...later];
  if (later.length > 0) {
    await ctx.storage.set(key, json({ ...hold, reports }));
    for (const report of later) await deleteInboxRow(client, sessionID, report.id);
  }
  await readmit(client, sessionID, reports);
  await ctx.storage.remove(key);
  if (hold.automationID && !ownWake)
    await ctx.experimental.automation
      .delete({ automationID: hold.automationID })
      .catch(() => undefined);
}

export async function registerPoolHold(ctx: Plugin.Context) {
  await ctx.session.hook(
    "retry",
    async ({ sessionID, error }) => {
      // No record is no hold: the report reaches the parent as before.
      try {
        await recordCooldown({ ctx, client: await ownService() }, sessionID, error);
      } catch {
        // An own service that cannot be found is no record either.
      }
    },
    { providerID: "claude-agent" },
  );
  await ctx.session.hook("experimental.step", async ({ sessionID, first }) => {
    if (!first) return;
    try {
      await holdOrRelease({ ctx, client: await ownService() }, sessionID);
    } catch {
      // The reports stay in the inbox: nothing is held when the own service cannot be found.
    }
  });
}
