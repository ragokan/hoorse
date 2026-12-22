import { NativeNotFoundError, type OwnServiceClient } from "../runtime/own-service.js";
import { recordDiagnostic } from "../runtime/diagnostics.js";
import { isRecord } from "./values.js";

type Active = Awaited<ReturnType<OwnServiceClient["session"]["active"]>>;

/**
 * What is running in a tree. A session that started a background job and ended its turn is idle
 * to native `session.active`: OpenCode wakes it only when the job finishes. So "running" is the
 * sessions executing now plus the sessions that own a running job.
 */
export interface ActiveWork {
  /** Sessions native reports executing now. */
  active: Active;
  /** Sessions that own a running background job, whether or not they also execute. */
  jobs: ReadonlySet<string>;
  /** The job list could not be read, so no session can be called idle. */
  unreadable: boolean;
  /** Sessions whose running jobs are all shell commands, with how many each runs. */
  commands?: ReadonlyMap<string, number>;
}

/** The job read gets its own bound, so a stalled list reads as unknown instead of eating a proof. */
export const JOB_READ_MS = 2_000;

/** Native lists a finished job until its session consumes it; only these mean the work is over. */
const finished = new Set(["completed", "error", "cancelled"]);

/**
 * Raised by a caller that cannot go on with a work set it could not read completely: a proof says
 * unknown instead, but an archive or a sweep holds, and retries once the list can be read.
 */
export class JobsUnreadableError extends Error {
  constructor() {
    super("Background jobs could not be read");
  }
}

/** Whether a session is running: executing now, or owning a running background job. */
export function working(work: ActiveWork, sessionID: string) {
  return work.active[sessionID] !== undefined || work.jobs.has(sessionID);
}

const reportedKey = Symbol.for("opencode-improved.active-work.v2");
const globals = globalThis as typeof globalThis & { [reportedKey]?: { reasons: Set<string> } };
const reported = (globals[reportedKey] ??= { reasons: new Set() });

const diagnostics = {
  route_not_found: {
    code: "delegation.jobs_route_not_found",
    message:
      "The OpenCode job list answered 404. Every supported OpenCode has it, so this is a proxy or a mis-route, not an old server: sessions that may wait on a background job read as unknown until it answers.",
  },
  unreadable: {
    code: "delegation.jobs_unreadable",
    message:
      "The OpenCode job list could not be read, or answered a shape this plugin does not recognize: sessions that may wait on a background job read as unknown until it can.",
  },
} as const;

/** One diagnostic per process and reason, however many proofs and Locations meet the same fault. */
async function report(reason: keyof typeof diagnostics) {
  if (reported.reasons.has(reason)) return;
  reported.reasons.add(reason);
  await recordDiagnostic(undefined, {
    ...diagnostics[reason],
    state: "failed",
    stage: "active",
    reason,
    attempts: 1,
  });
}

/** Running jobs' owners, or `unreadable` when the list cannot be read completely. */
type JobRead = NonNullable<ReturnType<typeof ownersOf>> | "unreadable";

/**
 * Absence of the route is never inferred from a 404. Every supported server has the job list: a
 * 404 is a proxy page, a mis-route or a removal, and a session that may wait on a job is then
 * unknown, never idle. A client that does not expose the call at all is likewise unknown.
 */
async function readJobs(
  client: OwnServiceClient,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<JobRead> {
  // One global list answers for every Location, so one read covers every member of a tree.
  const list = client.experimental?.job?.list;
  if (list === undefined) {
    await report("unreadable");
    return "unreadable";
  }
  let rows: unknown;
  try {
    const bound = AbortSignal.timeout(timeoutMs);
    rows = await list(
      {},
      { signal: signal === undefined ? bound : AbortSignal.any([signal, bound]) },
    );
  } catch (error) {
    // A caller that gave up is no failure of the read; a stalled or failed one is unknown.
    signal?.throwIfAborted();
    await report(error instanceof NativeNotFoundError ? "route_not_found" : "unreadable");
    return "unreadable";
  }
  const owners = ownersOf(rows);
  if (owners === undefined) await report("unreadable");
  return owners ?? "unreadable";
}

/**
 * Job kind does not affect ownership, including Code Mode; only the owner and status matter. A
 * session that runs nothing but shell commands is also counted apart, for the finished notification.
 */
function ownersOf(rows: unknown) {
  if (!Array.isArray(rows)) return undefined;
  const owners = new Set<string>();
  const commands = new Map<string, number>();
  const others = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row) || typeof row.sessionID !== "string" || typeof row.status !== "string")
      return undefined;
    if (row.status === "running") {
      owners.add(row.sessionID);
      if (row.kind === "shell") commands.set(row.sessionID, (commands.get(row.sessionID) ?? 0) + 1);
      else others.add(row.sessionID);
    }
    // Any other state is neither running nor known to be over: unknown, never settled.
    else if (!finished.has(row.status)) return undefined;
  }
  for (const id of others) commands.delete(id);
  return { owners, commands };
}

/**
 * The running work of the whole process: the active map and the job list answer for every member
 * of any tree, so they are never read per member.
 *
 * The two are separate reads of things that change on their own, and a session hands its work from
 * one to the other without ever being idle: it starts a job while it executes (active, then job),
 * and a finished job wakes it (job, then active). A fixed pair of reads can straddle either handoff
 * and see both false, so the reads are bracketed: active, jobs, active. An execution that starts a
 * job is seen by the first read or by the jobs; a job that ends and wakes its session is seen by the
 * jobs or by the second read. A session is working if either read of the active map shows it.
 * Brand-new work that starts and ends between two reads is not a handoff: the proofs compare
 * `session.time.idle` before and after, which every ended turn advances.
 *
 * A failed, stalled or 404 job read is `unreadable`, with one diagnostic per process and reason. It
 * needs no second active read: the answer cannot be better than the first.
 */
export async function activeWork(
  client: OwnServiceClient,
  signal?: AbortSignal,
  timeoutMs = JOB_READ_MS,
): Promise<ActiveWork> {
  const first = await client.session.active({ signal });
  const jobs = await readJobs(client, signal, timeoutMs);
  const second = jobs === "unreadable" ? first : await client.session.active({ signal });
  const active = { ...first, ...second };
  if (jobs === "unreadable") return { active, jobs: new Set(), unreadable: true };
  return {
    active,
    jobs: jobs.owners,
    unreadable: false,
    ...(jobs.commands.size > 0 ? { commands: jobs.commands } : {}),
  };
}
