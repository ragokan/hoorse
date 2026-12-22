// Session status, attention and rollup. The per-node bucket logic (display and quietness) is
// `nodeOwnBucket` / `nodeOwnQuietness` below; the rollup is in stores/sidebar.ts.
import { isParentQuestion } from "@hoorse/protocol/question-audience";
import type { FormInfo, PermissionRequest, SessionInfo, SessionStatus } from "../types";

export type ActivityState = "needs_input" | "running" | "usage_limited" | "failed" | "attention";

export type StatusBucket =
  | "needs_input"
  | "failed"
  | "usage_limited"
  | "running"
  | "waiting"
  | "attention"
  | "idle"
  | "done"
  | "unknown";
export type StatusTone = "idle" | "warning" | "running" | "waiting" | "success" | "muted" | "danger";
export type StatusIcon = "alert" | "dot" | "check" | "minus" | "question" | "x";
export type StatusVariant = "warning" | "running" | "waiting" | "error" | "success" | "muted" | "idle";

export interface StatusModel {
  bucket: StatusBucket;
  label: string;
  variant: StatusVariant;
  icon: StatusIcon;
  tone: StatusTone;
}

/** The app's status badge model: bucket, label ("Working", "Waiting", "Done"…), icon and tone. */
const STATUS_MODEL_BY_BUCKET: Record<StatusBucket, StatusModel> = {
  needs_input: { bucket: "needs_input", label: "Needs You", variant: "warning", icon: "alert", tone: "warning" },
  failed: { bucket: "failed", label: "Failed", variant: "error", icon: "x", tone: "danger" },
  usage_limited: { bucket: "usage_limited", label: "Usage limited", variant: "warning", icon: "alert", tone: "warning" },
  attention: { bucket: "attention", label: "Ready to review", variant: "success", icon: "check", tone: "success" },
  running: { bucket: "running", label: "Working", variant: "running", icon: "dot", tone: "running" },
  waiting: { bucket: "waiting", label: "Waiting", variant: "waiting", icon: "dot", tone: "waiting" },
  idle: { bucket: "idle", label: "Idle", variant: "idle", icon: "minus", tone: "idle" },
  done: { bucket: "done", label: "Done", variant: "muted", icon: "check", tone: "muted" },
  unknown: { bucket: "unknown", label: "Unknown", variant: "muted", icon: "question", tone: "muted" },
};

/** How long shell commands alone hold a finished turn's "Ready to review", as its push waits (notifications.md). */
export const COMMANDS_HOLD_MS = 5 * 60 * 1000;

/**
 * A session's running jobs as its status reads them: false for none, "commands" once they are all shell
 * commands and the tree's last turn ended `COMMANDS_HOLD_MS` ago, true while they count as work.
 */
export function jobsSource(jobs: readonly { kind: string }[], idleSince: number | undefined, now: number): boolean | "commands" {
  if (!jobs.length) return false;
  if (idleSince === undefined || jobs.some((job) => job.kind !== "shell")) return true;
  return now - idleSince < COMMANDS_HOLD_MS ? true : "commands";
}

/** The app's status badge model: bucket, label ("Working", "Waiting", "Done"…), icon and tone. */
export function sessionStatusModel(
  status: SessionStatus | undefined,
  activity: ActivityState | null,
  done = false,
  jobs: boolean | "commands" = false,
): StatusModel {
  if (activity === "needs_input") return STATUS_MODEL_BY_BUCKET.needs_input;
  if (status?.type === "busy" || (activity === "running" && status?.type !== "retry")) return STATUS_MODEL_BY_BUCKET.running;
  if (status?.type === "retry") return STATUS_MODEL_BY_BUCKET.waiting;
  if (activity === "usage_limited") return STATUS_MODEL_BY_BUCKET.usage_limited;
  if (activity === "failed") return STATUS_MODEL_BY_BUCKET.failed;
  // Commands past their hold leave a finished turn Ready to review until it is opened.
  if (jobs && status?.type === "idle" && !(jobs === "commands" && activity === "attention")) return STATUS_MODEL_BY_BUCKET.waiting;
  if (activity === "attention") return STATUS_MODEL_BY_BUCKET.attention;
  if (status?.type === "idle") return done ? STATUS_MODEL_BY_BUCKET.done : STATUS_MODEL_BY_BUCKET.idle;
  return STATUS_MODEL_BY_BUCKET.unknown;
}

/** Group order of the sidebar's "status" mode. */
export const STATUS_GROUP_ORDER: readonly StatusBucket[] = [
  "needs_input",
  "attention",
  "failed",
  "usage_limited",
  "running",
  "waiting",
  "idle",
  "done",
  "unknown",
];

export const STATUS_LABELS: Record<StatusBucket, string> = {
  needs_input: "Needs You",
  failed: "Failed",
  usage_limited: "Usage limited",
  attention: "Ready to review",
  running: "Working",
  waiting: "Waiting",
  idle: "Idle",
  done: "Done",
  unknown: "Unknown",
};

/** The icon model of a bucket alone (group headers, rolled-up rows). */
export function statusIconModel(bucket: StatusBucket): StatusModel {
  return STATUS_MODEL_BY_BUCKET[bucket];
}

const PRIORITY: readonly StatusBucket[] = [
  "needs_input",
  "failed",
  "usage_limited",
  "running",
  "waiting",
  "attention",
  "idle",
  "done",
  "unknown",
];

export function mostUrgentSessionStatus(buckets: Iterable<StatusBucket>): StatusBucket | null {
  const set = new Set(buckets);
  return PRIORITY.find((bucket) => set.has(bucket)) ?? null;
}

/** 0.7: an idle/read parent waits on its own descendants instead of claiming their turn. */
export function rollupSessionStatus(own: StatusBucket, children: readonly StatusBucket[]): StatusBucket {
  const child = mostUrgentSessionStatus(children);
  if (!child) return own;
  // Acknowledging the parent does not require separately acknowledging each child.
  if (own === "done" && child === "idle") return own;
  if (
    (child === "running" || child === "waiting") &&
    (own === "idle" || own === "done" || own === "attention" || own === "waiting")
  )
    return "waiting";
  return mostUrgentSessionStatus([own, child]) ?? own;
}

// ---- annotations / unread ----

/** The opencode-improved annotation of a session (`metadata["opencode-improved"]`), if valid. */
export function sessionAnnotation(session: Pick<SessionInfo, "id" | "metadata">) {
  const annotation = session.metadata?.["opencode-improved"] as Record<string, unknown> | null | undefined;
  if (annotation == null || typeof annotation !== "object") return null;
  if (annotation.v !== 1 || annotation.sessionID !== session.id) return null;
  const rev = annotation.rev;
  if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) return null;
  const unread = annotation.unread as { at?: unknown } | undefined;
  if (unread !== undefined && (typeof unread !== "object" || unread === null || typeof unread.at !== "number"))
    return null;
  const sideChats = annotation.sideChats;
  return {
    v: 1 as const,
    sessionID: session.id,
    rev,
    ...(unread ? { unread: { at: unread.at as number } } : {}),
    sideChats: Array.isArray(sideChats)
      ? sideChats.filter((id): id is string => typeof id === "string" && id.length > 0)
      : undefined,
  };
}

/**
 * The Side chats a session's own record lists (protocol session-annotation.ts `ownedSideChats`).
 * A copy of another session's record counts for nothing. The record's fields are checked one
 * reader at a time, so a malformed `unread` doesn't hide the Side chats, and a `sideChats` with
 * an empty or non-string entry lists none.
 */
export function ownedSideChats(session: Pick<SessionInfo, "id" | "metadata">): readonly string[] {
  const marker = session.metadata?.["opencode-improved"] as Record<string, unknown> | null | undefined;
  if (marker == null || typeof marker !== "object" || Array.isArray(marker)) return [];
  if (marker.v !== 1 || marker.sessionID !== session.id) return [];
  const rev = marker.rev;
  if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) return [];
  const sideChats = marker.sideChats;
  if (sideChats === undefined) return [];
  if (!Array.isArray(sideChats) || !sideChats.every((id) => typeof id === "string" && id.length > 0)) return [];
  return sideChats as string[];
}

/**
 * Unread: completed since the user last viewed it, or marked unread. A nested child never is: its
 * parent owns the read state.
 */
export function sessionIsUnread(session: SessionInfo, nested = Boolean(session.parentID)): boolean {
  if (nested) return false;
  const viewed = session.time.viewed ?? 0;
  const marked = sessionAnnotation(session)?.unread;
  if (marked && viewed <= marked.at) return true;
  return (session.time.idle ?? 0) > viewed;
}

// ---- question audience ----

/**
 * Whether a session's answerable questions go to its parent agent: true for a native child
 * (it has a `parentID`), false for a root, undefined while the host's catalog doesn't hold the
 * session (its questions stay human input). Native ancestry alone decides, as the plugin routes them;
 * there is no read and no pending state.
 */
export type QuestionAudience = boolean | undefined;

export { isParentQuestion };

export function questionInput(forms: readonly FormInfo[] | undefined, delegated: QuestionAudience) {
  const routed = delegated === true ? (forms ?? []).filter(isParentQuestion).length : 0;
  return { human: (forms?.length ?? 0) - routed, waitingForParent: routed > 0 };
}

/** A failed session's pool usage limit; `retryAt` when the pool said. */
export interface SessionUsageLimit {
  retryAt: number | null;
}

/**
 * The app's `sessionActivity`. `usageLimit` is the session's usage limit (`HostStore.sessionUsageLimit`);
 * `usageLimited: true` says the same without the details.
 */
export function sessionActivity(input: {
  session: SessionInfo;
  nested?: boolean;
  status?: SessionStatus;
  permissions?: readonly PermissionRequest[];
  forms?: readonly FormInfo[];
  questionAudience?: QuestionAudience;
  usageLimited?: boolean;
  usageLimit?: SessionUsageLimit | null;
}): ActivityState | null {
  const forms = questionInput(input.forms, input.questionAudience);
  if (input.permissions?.length || forms.human) return "needs_input";
  if (forms.waitingForParent) return "running";
  if (input.status?.type === "busy" || input.status?.type === "retry") return "running";
  if (input.session.outcome === "failed" && (input.usageLimited || input.usageLimit)) return "usage_limited";
  if (!sessionIsUnread(input.session, input.nested)) return null;
  return input.session.outcome === "failed" ? "failed" : "attention";
}

// ---- settled activity ----

/** A session's activity with what the settled rule reads: its parent and whether it works itself. */
export interface SettlingActivity {
  id: string;
  parentID?: string;
  activity: ActivityState | null;
  /** OpenCode runs it (busy or retrying, which includes a tool waiting for an answer) or it owns a running job. */
  working: boolean;
}

/**
 * Whether each entry or a descendant still works (`readSubtreesWorking`). A turn can end while a
 * subagent or a background job runs, and OpenCode wakes the session when that work reports. This is
 * the plugin's settlement rule, which holds the daemon's Done notification, and the sidebar shows
 * such a session as Waiting. Descendants are the entries whose parent is among them; a malformed
 * parent cycle stops at the session already being visited.
 */
export function subtreesWorking(entries: readonly Pick<SettlingActivity, "id" | "parentID" | "working">[]): boolean[] {
  const positions = new Map(entries.map((entry, at) => [entry.id, at]));
  const children = entries.map((): number[] => []);
  entries.forEach((entry, at) => {
    const parent = entry.parentID ? positions.get(entry.parentID) : undefined;
    if (parent !== undefined && parent !== at) children[parent]!.push(at);
  });
  const known = new Map<number, boolean>();
  const works = (at: number, visiting: Set<number>): boolean => {
    const cached = known.get(at);
    if (cached !== undefined) return cached;
    visiting.add(at);
    const result = entries[at]!.working || children[at]!.some((child) => !visiting.has(child) && works(child, visiting));
    visiting.delete(at);
    known.set(at, result);
    return result;
  };
  return entries.map((_, at) => works(at, new Set()));
}

/**
 * "Fully done or needs you": each entry's activity, where attention
 * waits as `running` while the session's subtree still works. Input, failure and usage limit are
 * never held. The dock badge, the Command Center's folder activity and a Side chat tab's unread dot
 * count a session once, when its subagents and jobs have reported back.
 */
export function settleActivities(entries: readonly SettlingActivity[]): (ActivityState | null)[] {
  const working = subtreesWorking(entries);
  return entries.map((entry, at) => (entry.activity === "attention" && working[at] ? "running" : entry.activity));
}

/** `roots` and every unarchived catalog descendant of theirs, roots first (`withDescendants`). */
export function withDescendants(
  catalog: readonly SessionInfo[],
  roots: readonly SessionInfo[],
  childrenByParent?: ReadonlyMap<string, readonly SessionInfo[]>,
): SessionInfo[] {
  let byParent = childrenByParent;
  if (!byParent) {
    const built = new Map<string, SessionInfo[]>();
    for (const session of catalog) {
      if (!session.parentID || session.time.archived) continue;
      const list = built.get(session.parentID);
      if (list) list.push(session);
      else built.set(session.parentID, [session]);
    }
    byParent = built;
  }
  const members = [...roots];
  const seen = new Set(members.map((session) => session.id));
  for (let at = 0; at < members.length; at++)
    for (const child of byParent.get(members[at]!.id) ?? [])
      if (!seen.has(child.id)) {
        seen.add(child.id);
        members.push(child);
      }
  return members;
}

/** The dock badge's count: settled activities that want the user, or undefined for none. */
export function dockBadgeCount(activities: readonly (ActivityState | null)[]): number | undefined {
  const count = activities.filter(
    (activity) => activity === "attention" || activity === "needs_input" || activity === "usage_limited" || activity === "failed",
  ).length;
  return count > 0 ? count : undefined;
}

// ---- done ----

export const IDLE_DONE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * "Done": the user marked the session done at its current execution boundary, or it has been
 * quiet for a day. Only where the plugin supports Mark as done (`supported`).
 */
export function sessionIsDone(
  session: SessionInfo,
  markedStay: number | null | undefined,
  now = Date.now(),
): boolean {
  if (markedStay === undefined) return false;
  const stay = sessionDoneStay(session);
  return markedStay === stay || now - stay >= IDLE_DONE_AFTER_MS;
}

/** The latest native execution boundary, the chat's last run; renaming and viewing do not move it. */
export function sessionDoneStay(session: Pick<SessionInfo, "time">): number {
  return Math.max(session.time.created, session.time.busy ?? 0, session.time.idle ?? 0);
}

// ---- per-node buckets (readOwnBuckets + rollup) ----

export interface StatusSources {
  connected: boolean;
  status?: SessionStatus;
  permissions?: readonly PermissionRequest[];
  forms?: readonly FormInfo[];
  done: boolean;
  /**
   * The session owns a running job of any kind: shell, Code Mode, subagent launch or media
   * (`HostStore.sessionRunningJobs`). An idle session with one reads "Waiting"; "commands" (`jobsSource`)
   * lets an unread finished turn read "Ready to review".
   */
  jobs?: boolean | "commands";
  usageLimited?: boolean;
  usageLimit?: SessionUsageLimit | null;
  questionAudience?: QuestionAudience;
}

/**
 * One session's own status model, before rolling up children. `nested`: shown under its parent. `quiet`
 * drops the usage-limit warning and the nested-failure mark, so a warning cannot outrank the native state
 * ("Warning display can outrank active descendants; Done must retain native quietness").
 */
export function nodeOwnStatusModel(session: SessionInfo, nested: boolean, sources: StatusSources, quiet = false): StatusModel {
  if (!sources.connected) return sessionStatusModel(undefined, null);
  const activity = sessionActivity({
    session,
    nested,
    status: sources.status,
    permissions: sources.permissions,
    forms: sources.forms,
    questionAudience: sources.questionAudience,
    usageLimited: quiet ? undefined : sources.usageLimited,
    usageLimit: quiet ? undefined : sources.usageLimit,
  });
  // A nested child with a failed outcome marks itself failed (it has no unread of its own).
  const childFailed = !quiet && nested && session.outcome === "failed";
  return sessionStatusModel(sources.status, activity ?? (childFailed ? "failed" : null), sources.done, sources.jobs);
}

/** One session's own bucket, before rolling up children. `nested`: shown under its parent. */
export function nodeOwnBucket(session: SessionInfo, nested: boolean, sources: StatusSources): StatusBucket {
  return nodeOwnStatusModel(session, nested, sources).bucket;
}

/** One session's own bucket for "quietness" (whether Mark as done applies): `nodeOwnBucket` without the usage-limit warning or the nested-failure mark. */
export function nodeOwnQuietness(session: SessionInfo, nested: boolean, sources: StatusSources): StatusBucket {
  return nodeOwnStatusModel(session, nested, sources, true).bucket;
}

/** Whether the session waits on a person: a permission or a human (not parent-routed) question. An open needs_user item is Attention, not a wait. */
export function nodeNeedsInput(sources: Pick<StatusSources, "permissions" | "forms" | "questionAudience">): boolean {
  return !!sources.permissions?.length || questionInput(sources.forms, sources.questionAudience).human > 0;
}

/**
 * Whether "Mark as done" applies to the session itself: supported,
 * connected, not archived, not already done, settled at least once (its `time.idle`), idle and
 * with nothing to show. A session that never ran has no boundary to mark, so the host would refuse
 * it. A tree row also needs its subtree quiet (`SidebarModel.canMarkDone`).
 */
export function canMarkSessionDone(input: {
  supported: boolean;
  connected: boolean;
  session: SessionInfo | undefined;
  done: boolean;
  status: SessionStatus | undefined;
  nested: boolean;
  permissions?: readonly PermissionRequest[];
  forms?: readonly FormInfo[];
}): boolean {
  const { session } = input;
  if (!input.supported || !input.connected || !session || session.time.archived || input.done) return false;
  // The plugin marks the session at its latest execution boundary; a session that never ran has none.
  if (session.time.idle === undefined) return false;
  if (input.status?.type !== "idle") return false;
  return (
    sessionActivity({ session, nested: input.nested, status: input.status, permissions: input.permissions, forms: input.forms }) ===
    null
  );
}