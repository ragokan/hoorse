import type { Context } from "@opencode/plugin/promise/plugin";
import type { SessionInfo } from "@opencode/client";
import type { OwnServiceClient } from "../runtime/own-service.js";
import { joined } from "../runtime/promise.js";
import { mapBounded } from "../shared/bounded.js";
import { withAdmissions } from "./admission.js";
import { observedSubtree, subtree, SubtreeLimitError } from "./ancestry.js";
import { isAttentionNotice } from "./attention.js";
import { activeWork, working, type ActiveWork } from "./active-work.js";
import { missingLocation, missingSession } from "./native-errors.js";
import { pendingPoolResume } from "../accounts/claude/auto-resume.js";
import { reportRetiredMembers } from "./settlement-diagnostics.js";

/**
 * Where a session's turns stand: native sets `busy` when a turn starts and advances `idle` when it
 * ends. A reader that compares two markers learns that a turn ran between its reads, even one that
 * began and ended without any `session.active` read seeing it.
 */
function turnMarker(session: Pick<SessionInfo, "time">) {
  return `${session.time.busy ?? ""}/${session.time.idle ?? ""}`;
}

export const settlement = "subtree-v1";
/** How long an idle session's shell commands hold its finished notification: a dev server never ends. */
export const COMMANDS_HOLD_MS = 5 * 60_000;
const MEMBER_READS = 3;
const REFRESH_READS = 16;

type MemberInput = Awaited<ReturnType<typeof readMemberInput>>;
interface Observation {
  root?: SessionInfo;
  running: boolean;
  unknown: boolean;
  /** With shell commands set aside: how many the tree runs. */
  commands?: number;
}
interface LocalSnapshot extends Observation {
  turns: Map<string, string>;
  retired: number;
}

async function members(
  client: OwnServiceClient,
  rootID: string,
  signal: AbortSignal,
  notification: boolean,
) {
  try {
    return notification
      ? await subtree(rootID, signal, 256, client)
      : await observedSubtree(client, rootID, signal, 256);
  } catch (error) {
    if (error instanceof SubtreeLimitError) return undefined;
    throw error;
  }
}

/**
 * Keep missing lists distinct from empty lists. Only an error naming this member's own folder
 * counts; each read is caught alone because `joined` would otherwise hide the tag.
 */
async function readMemberInput(
  client: OwnServiceClient,
  id: string,
  directory: string | undefined,
  signal: AbortSignal,
) {
  const gone = missingLocation(directory);
  const [inbox, forms, permissions] = await joined(
    [
      client.session.inbox.list({ sessionID: id }, { signal }),
      client.session.form.list({ sessionID: id }, { signal }).catch(gone),
      client.permission.list({ sessionID: id }, { signal }).catch(gone),
    ],
    signal,
  );
  return { inbox, forms, permissions };
}

/**
 * Notification policy only: a completed, idle member cannot hold a form without an active turn.
 * The native form/permission APIs require its Location; any list that did answer must be empty.
 * Active/jobs/recovery were proven idle before this read, and turn markers are checked afterwards.
 */
function retireMissingMember(
  session: SessionInfo,
  input: Awaited<ReturnType<typeof readMemberInput>>,
) {
  return (
    session.outcome !== undefined &&
    session.time.idle !== undefined &&
    (session.time.busy ?? 0) <= session.time.idle &&
    input.inbox.length === 0 &&
    (input.forms?.length ?? 0) === 0 &&
    (input.permissions?.length ?? 0) === 0
  );
}

async function snapshotInput(
  client: OwnServiceClient,
  sessions: SessionInfo[],
  rootID: string,
  signal: AbortSignal,
  notification: boolean,
) {
  let root: SessionInfo | undefined;
  const retired: SessionInfo[] = [];
  for (let offset = 0; offset < sessions.length; offset += MEMBER_READS) {
    const batch = sessions.slice(offset, offset + MEMBER_READS);
    const inputs = await joined(
      batch.map((member) => readMemberInput(client, member.id, member.location?.directory, signal)),
      signal,
    );
    for (const [index, input] of inputs.entries()) {
      const member = batch[index];
      if (input.forms === undefined || input.permissions === undefined) {
        if (!notification || member.id === rootID || !retireMissingMember(member, input))
          return undefined;
        retired.push(member);
        continue;
      }
      const complete = { inbox: input.inbox, forms: input.forms, permissions: input.permissions };
      if (member.id === rootID) root = member;
      if (!quiet(complete)) return undefined;
    }
  }
  return { root, retired };
}

function turnsOf(sessions: readonly SessionInfo[]) {
  return new Map(sessions.map((session) => [session.id, turnMarker(session)]));
}

/** Whether any member has run a turn since `known`, or has gone. */
function turned(known: ReadonlyMap<string, string>, now: ReadonlyMap<string, SessionInfo>) {
  return [...known].some(([id, turn]) => {
    const member = now.get(id);
    return member === undefined || turnMarker(member) !== turn;
  });
}

/** Every member as native has it now, or `undefined` if one was deleted meanwhile. */
async function refreshedMembers(
  client: OwnServiceClient,
  ids: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const found = await mapBounded(
    [...ids],
    REFRESH_READS,
    async (id) => client.session.get({ sessionID: id }, { signal }).catch(missingSession),
    signal,
  );
  if (!found.every((member) => member !== undefined)) return undefined;
  return new Map(found.map((member) => [member.id, member]));
}

/**
 * What running evidence alone says about the members, before any input is read: executing or
 * owning a running job, or holding a recovery. Unknown only if the job list could not be read, so
 * that nothing certifies a session as idle that may be waiting on a job.
 */
async function workState(ctx: Context, ids: Set<string>, work: ActiveWork, signal: AbortSignal) {
  const native = [...ids].filter((id) => working(work, id));
  const running = native.length > 0 || (await recovering(ctx, ids, signal));
  return { running, unknown: !running && work.unreadable };
}

/** Whether any member holds a recovery admission that is not yet proven ended. */
async function recovering(ctx: Context, ids: Iterable<string>, signal: AbortSignal) {
  for (const id of ids) if (await pendingPoolResume(ctx, id, signal)) return true;
  return false;
}

/** The work without the sessions that run nothing but shell commands. */
function commandsAside(work: ActiveWork): ActiveWork {
  return { ...work, jobs: new Set([...work.jobs].filter((id) => !work.commands?.has(id))) };
}

/** Blank, failed and retained descendants can all be quiet. */
function quiet({ inbox, forms, permissions }: MemberInput) {
  return (
    !inbox.some((item) => !isAttentionNotice(item)) &&
    forms?.length === 0 &&
    permissions?.length === 0
  );
}

async function localSnapshot(
  ctx: Context,
  client: OwnServiceClient,
  rootID: string,
  ids: Set<string>,
  signal: AbortSignal,
  notification: boolean,
  aside: boolean,
): Promise<LocalSnapshot> {
  return withAdmissions(
    [...ids],
    async () => {
      const result: LocalSnapshot = {
        running: false,
        unknown: false,
        turns: new Map(),
        retired: 0,
      };
      const children = await members(client, rootID, signal, notification);
      if (children === undefined) return { ...result, unknown: true };
      const currentIDs = new Set([rootID, ...children.map((child) => child.id)]);
      if (currentIDs.size !== ids.size || [...currentIDs].some((id) => !ids.has(id)))
        return { ...result, unknown: true };
      const session = await client.session.get({ sessionID: rootID }, { signal });
      const known = turnsOf([session, ...children]);
      const work = await activeWork(client, signal);
      const state = await workState(ctx, ids, aside ? commandsAside(work) : work, signal);
      if (state.running || state.unknown) return { ...result, ...state };
      const input = await snapshotInput(
        client,
        [session, ...children],
        rootID,
        signal,
        notification,
      );
      if (input === undefined || session.outcome === undefined) return { ...result, unknown: true };
      // An entire turn and its job can cross the read bracket. Re-read every member's busy and idle markers.
      const now = await refreshedMembers(client, ids, signal);
      if (now === undefined || turned(known, now)) return { ...result, unknown: true };
      return {
        ...result,
        root: input.root,
        turns: turnsOf([...now.values()]),
        retired: input.retired.length,
        ...(aside
          ? { commands: [...ids].reduce((sum, id) => sum + (work.commands?.get(id) ?? 0), 0) }
          : {}),
      };
    },
    signal,
  );
}

export async function observeDescendants(
  ctx: Context,
  client: OwnServiceClient,
  rootID: string,
  work: ActiveWork,
  signal: AbortSignal,
  notification = false,
  /** Shell commands don't count as work; `work` comes with them already set aside. */
  aside = false,
): Promise<Observation> {
  if (working(work, rootID)) return { running: true, unknown: false };
  const children = await members(client, rootID, signal, notification);
  if (children === undefined) return { running: false, unknown: true };
  const ids = new Set([rootID, ...children.map((child) => child.id)]);
  if ([...ids].some((id) => working(work, id))) return { running: true, unknown: false };
  const before = await localSnapshot(ctx, client, rootID, ids, signal, notification, aside);
  if (before.running || before.unknown) return before;
  const after = await localSnapshot(ctx, client, rootID, ids, signal, notification, aside);
  if (after.running || after.unknown) return after;
  if ([...after.turns].some(([id, turn]) => turn !== before.turns.get(id)))
    return { ...after, unknown: true };
  signal.throwIfAborted();
  if (notification) await reportRetiredMembers(ctx, rootID, after.retired);
  return after;
}

/**
 * The shell commands that are all that still runs in a tree whose root has been idle for
 * `COMMANDS_HOLD_MS`; undefined while anything else holds it: a turn, a subagent, a script or
 * another job, a recovery, or input that waits.
 */
export async function commandsLeft(
  ctx: Context,
  client: OwnServiceClient,
  rootID: string,
  work: ActiveWork,
  signal: AbortSignal,
  now: number,
): Promise<number | undefined> {
  if (!work.commands) return undefined;
  const { time } = await client.session.get({ sessionID: rootID }, { signal });
  if (time.idle === undefined || (time.busy ?? 0) > time.idle) return undefined;
  if (now - time.idle < COMMANDS_HOLD_MS) return undefined;
  const rest = await observeDescendants(
    ctx,
    client,
    rootID,
    commandsAside(work),
    signal,
    true,
    true,
  );
  return rest.running || rest.unknown ? undefined : rest.commands || undefined;
}
