// History's bulk delete and unarchive over the Core's HostStore (unarchive / deleteSession).
// Running counts come from the Core's status, which is the set of active sessions.
import { isNotFound, type SessionInfo, type SessionNode, type SessionStatus } from "../../../core";
import type { ConfirmDialogInput } from "../../../ui";
import { sessionRowKey } from "../../sidebar/logic";

/** How many native calls one bulk action keeps in flight. */
export const BULK_CONCURRENCY = 4;

export type BulkAction = "delete" | "unarchive";

/** What a bulk action needs of a host: a HostStore satisfies it; tests pass their own. */
export interface BulkStore {
  /** The host's session reads, for a fresh delete inspection; absent in test stubs (catalog fallback). */
  api?: {
    getSession(sessionID: string, signal?: AbortSignal): Promise<SessionInfo>;
    listSessions(
      query: { parentID?: string | null; limit?: number; cursor?: string },
      signal?: AbortSignal,
    ): Promise<{ data: readonly SessionInfo[]; cursor: { next?: string | null } }>;
    activeSessions(signal?: AbortSignal): Promise<Record<string, unknown>>;
  };
  connected(): boolean;
  sessions(): readonly SessionInfo[];
  archivedSessions(): readonly SessionInfo[] | undefined;
  sessionStatus(id: string): SessionStatus | undefined;
  unarchive(id: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  sync(): Promise<void>;
  loadArchived(): Promise<void>;
}

/** What a bulk action reaches on a host. */
export interface BulkHost {
  store(serverId: string): BulkStore | null;
  /** The host's label, for messages. */
  label(serverId: string): string;
}

export interface BulkFailure {
  key: string;
  title: string;
  message: string;
}
export interface BulkOutcome {
  action: BulkAction;
  /** Sessions the action was asked to act on, plus the child sessions Unarchive took along that failed. */
  total: number;
  succeeded: string[];
  failed: BulkFailure[];
  /** Sessions Unarchive restored above a child it could not: Retry runs their branch again to reach it. */
  partial: string[];
  /** Nothing to do for these, with the reason; not a failure. */
  skipped: { key: string; title: string; reason: string }[];
  /** The user pressed Stop; sessions not yet started were left alone. */
  stopped: boolean;
}
interface BulkProgress {
  done: number;
  total: number;
}

const title = (node: SessionNode) => node.session.title?.trim() || "Untitled session";
const messageOf = (error: unknown) => (error instanceof Error && error.message ? error.message : "The host refused the request.");

/**
 * Runs `worker` over `items` with at most `limit` in flight. An aborted signal stops starting new
 * items and lets the ones in flight finish. Returns how many items were started.
 */
async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<number> {
  let next = 0;
  async function lane() {
    for (;;) {
      if (next >= items.length || signal?.aborted) return;
      const index = next++;
      await worker(items[index]!, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return next;
}

interface HostCatalog {
  byID: Map<string, SessionInfo>;
  children: Map<string, string[]>;
}
/** Every session the host holds, active and archived (a parent's native delete takes archived children too). */
function hostCatalog(store: BulkStore): HostCatalog {
  const byID = new Map<string, SessionInfo>();
  const children = new Map<string, string[]>();
  const sessions = [...store.sessions(), ...(store.archivedSessions() ?? [])];
  for (const session of sessions) {
    if (byID.has(session.id)) continue;
    byID.set(session.id, session);
    if (session.parentID) {
      const list = children.get(session.parentID);
      if (list) list.push(session.id);
      else children.set(session.parentID, [session.id]);
    }
  }
  return { byID, children };
}
function descendants(catalog: HostCatalog, id: string, into = new Set<string>()) {
  for (const child of catalog.children.get(id) ?? []) {
    if (into.has(child)) continue;
    into.add(child);
    descendants(catalog, child, into);
  }
  return into;
}
/** The nearest native ancestor of `id` among `selected`: that ancestor's action reaches it. */
function selectedAncestor(catalog: HostCatalog, id: string, selected: ReadonlyMap<string, SessionNode>) {
  const seen = new Set<string>();
  let parent = catalog.byID.get(id)?.parentID;
  while (parent && !seen.has(parent)) {
    const node = selected.get(parent);
    if (node) return node;
    seen.add(parent);
    parent = catalog.byID.get(parent)?.parentID;
  }
  return undefined;
}

function byHost(nodes: readonly SessionNode[]) {
  const hosts = new Map<string, SessionNode[]>();
  for (const node of nodes) {
    const list = hosts.get(node.serverId);
    if (list) list.push(node);
    else hosts.set(node.serverId, [node]);
  }
  return hosts;
}

/** Every session a projected branch holds under `node`. */
const below = (node: SessionNode): SessionNode[] => node.children.flatMap((child) => [child, ...below(child)]);

/** Whether a projected archived branch contains the selected child. */
function containsSession(outer: SessionNode, inner: SessionNode): boolean {
  return outer.children.some(
    (child) => (child.serverId === inner.serverId && child.session.id === inner.session.id) || containsSession(child, inner),
  );
}

/** The selected sessions an action must address itself: those no selected ancestor already covers. */
function branchRoots(nodes: readonly SessionNode[], host: BulkHost) {
  const roots: SessionNode[] = [];
  const covered: SessionNode[] = [];
  for (const [serverId, group] of byHost(nodes)) {
    const store = host.store(serverId);
    if (!store) {
      roots.push(...group);
      continue;
    }
    const catalog = hostCatalog(store);
    const selected = new Map(group.map((node) => [node.session.id, node]));
    for (const node of group) {
      const outer = selectedAncestor(catalog, node.session.id, selected);
      if (!outer) roots.push(node);
      else covered.push(node);
    }
  }
  return { roots, covered };
}

export interface DeletePlan {
  /** What the user selected. */
  selected: number;
  /** Sessions removed in all: the selection plus every native descendant it takes along. */
  total: number;
  /** Native descendants beyond the selection. */
  childSessions: number;
  /** How many of the selected sessions have native children. */
  parents: number;
  running: number;
  /** Whether running sessions could not be counted (a host did not answer). */
  runningUnknown: boolean;
  /** Whether a host's archive had not been read, so its archived children could not be counted. */
  archiveUnknown: boolean;
  roots: SessionNode[];
  /** Each root with the selected sessions beneath it, which its delete removes too. */
  groups: Map<string, SessionNode[]>;
  /** The sessions (`sessionRowKey`) it takes that are in use: running, or not archived. */
  live: ReadonlySet<string>;
}

/** What a fresh host read says a delete takes: every native descendant id, and how many run. */
export interface NativeDeleteCounts {
  descendants: number;
  running: number;
  ids: ReadonlySet<string>;
  /** Those among `ids` that are running, or not archived. */
  live: ReadonlySet<string>;
}

/**
 * inspectNativeDelete: walk native parentIDs on the owning host, not the
 * local replica — omit archive/search/location filters so archived descendants count — then
 * read session.active for the running count. Throws when the host cannot answer.
 */
export async function inspectNativeDelete(
  store: BulkStore,
  sessionID: string,
  signal?: AbortSignal,
): Promise<NativeDeleteCounts> {
  const api = store.api;
  if (!api) throw new Error("The host cannot be inspected for native descendants.");
  const ids = new Set([sessionID]);
  const live = new Set<string>();
  // A session already gone has nothing left to lose.
  const root = await api.getSession(sessionID, signal).catch((error: unknown) => {
    if (isNotFound(error)) return null;
    throw error;
  });
  if (root && !root.time.archived) live.add(sessionID);
  for (const parentID of ids) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      signal?.throwIfAborted();
      const page = await api.listSessions({ parentID, limit: 200, ...(cursor ? { cursor } : {}) }, signal);
      for (const child of page.data) {
        if (child.parentID !== parentID) throw new Error("OpenCode returned an unexpected child session");
        ids.add(child.id);
        if (!child.time.archived) live.add(child.id);
      }
      cursor = page.cursor.next ?? undefined;
      if (cursor && seen.has(cursor)) throw new Error("OpenCode repeated a session page");
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  const active = await api.activeSessions(signal);
  const running = [...ids].filter((id) => active[id]);
  for (const id of running) live.add(id);
  return { descendants: ids.size - 1, running: running.length, ids, live };
}
/**
 * Walks every root of one host in the bulk pool (a remote host answers each page in a round trip, so one root
 * after another is slow before the confirmation shows). One walk failing, or the signal aborting, stops the
 * rest and rejects: the caller then falls back to the catalog counts.
 */
async function inspectRoots(store: BulkStore, roots: readonly SessionNode[], signal?: AbortSignal): Promise<NativeDeleteCounts[]> {
  const walk = new AbortController();
  const stop = () => walk.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  const counted: NativeDeleteCounts[] = [];
  try {
    await runPool(
      roots,
      BULK_CONCURRENCY,
      async (root, index) => {
        try {
          counted[index] = await inspectNativeDelete(store, root.session.id, walk.signal);
        } catch (error) {
          stop();
          throw error;
        }
      },
      walk.signal,
    );
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  if (counted.length !== roots.length || counted.some((counts) => !counts)) throw new Error("The delete inspection did not finish.");
  return counted;
}

/** Counts what a delete takes: a selected parent takes its native children, archived ones included. */
export async function planDelete(nodes: readonly SessionNode[], host: BulkHost, signal?: AbortSignal): Promise<DeletePlan> {
  const { roots, covered } = branchRoots(nodes, host);
  const groups = new Map(roots.map((root) => [sessionRowKey(root), [root]]));
  let total = 0;
  let parents = 0;
  let running = 0;
  let runningUnknown = false;
  let archiveUnknown = false;
  const live = new Set<string>();
  const inUse = (serverId: string, id: string) => live.add(sessionRowKey({ serverId, session: { id } }));
  for (const [serverId, group] of byHost(nodes)) {
    const store = host.store(serverId);
    if (!store) {
      // Without the host there is no catalog to count from, so only the selection is certain.
      total += group.length;
      runningUnknown = true;
      continue;
    }
    const catalog = hostCatalog(store);
    const mine = roots.filter((entry) => entry.serverId === serverId);
    // Fresh counts from the host (inspectNativeDelete): every native descendant, archived ones
    // included, and the running set — never the possibly-unread local replica alone. A failed
    // fresh read falls back to the catalog counts with their unknowns stated.
    const fresh = store.api ? await inspectRoots(store, mine, signal).catch(() => null) : null;
    const everything = new Set(group.map((node) => node.session.id));
    if (fresh) {
      for (const counts of fresh) {
        if (counts.descendants) parents += 1;
        running += counts.running;
        for (const id of counts.ids) everything.add(id);
        for (const id of counts.live) inUse(serverId, id);
      }
    } else {
      if (store.archivedSessions() === undefined) archiveUnknown = true;
      for (const node of group) {
        const below = descendants(catalog, node.session.id);
        if (below.size) parents += 1;
        for (const child of below) everything.add(child);
      }
      if (!store.connected()) runningUnknown = true;
      else running += [...everything].filter((id) => store.sessionStatus(id)?.type === "busy").length;
      for (const id of everything) {
        const known = catalog.byID.get(id);
        if ((known && !known.time.archived) || store.sessionStatus(id)?.type === "busy") inUse(serverId, id);
      }
    }
    total += everything.size;
    // A selected session under a selected root goes with that root.
    for (const root of mine) {
      const below = descendants(catalog, root.session.id);
      for (const node of covered)
        if (node.serverId === serverId && below.has(node.session.id)) groups.get(sessionRowKey(root))?.push(node);
    }
  }
  return { selected: nodes.length, total, childSessions: total - nodes.length, parents, running, runningUnknown, archiveUnknown, roots, groups, live };
}

/**
 * A confirmation can stay open for any length of time, so the host is read again once it is confirmed, and
 * asked again if the delete now takes a session that started running or was restored. Resolves the read
 * to delete from, or null when declined.
 */
export async function confirmFresh<T extends { live: ReadonlySet<string> }>(
  shown: T,
  ask: (state: T, changed: boolean) => Promise<boolean>,
  read: () => Promise<T>,
): Promise<T | null> {
  for (let changed = false; await ask(shown, changed); changed = true) {
    const now = await read();
    if ([...now.live].every((key) => shown.live.has(key))) return now;
    shown = now;
  }
  return null;
}

const CHANGED = "A session here started running or was restored since you were asked. ";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function deleteConfirmation(plan: DeletePlan, changed = false): ConfirmDialogInput {
  let children = plan.childSessions
    ? ` ${plural(plan.parents, "of them has", "of them have")} native child sessions, so ${plural(plan.childSessions, "more child session is", "more child sessions are")} deleted with them (${plural(plan.total, "session", "sessions")} in total), including archived sessions, even when the filters do not show them.`
    : " None of them has native child sessions.";
  // Without the archive the count above can only be a floor, and "None" is no longer known.
  if (plan.archiveUnknown)
    children = `${plan.childSessions ? children : ""} Archived child sessions have not been read yet, so more of them may be deleted with these.`;
  let running = "";
  if (plan.running) running = ` ${plural(plan.running, "session is", "sessions are")} currently running.`;
  else if (plan.runningUnknown) running = " Whether any are running could not be checked.";
  return {
    title: `Delete ${plural(plan.selected, "session", "sessions")}?`,
    message: `${changed ? CHANGED : ""}Permanently delete ${plural(plan.selected, "selected session", "selected sessions")} and all their messages.${children}${running} This cannot be undone.`,
    confirmLabel: `Delete ${plan.total === plan.selected ? plural(plan.selected, "session", "sessions") : plural(plan.total, "session", "sessions")}`,
    destructive: true,
  };
}

export async function runDelete(plan: DeletePlan, host: BulkHost, options: BulkRunOptions = {}): Promise<BulkOutcome> {
  const outcome = emptyOutcome("delete", plan.selected);
  let done = 0;
  const hosts = new Set<string>();
  const started = await runPool(
    plan.roots,
    options.concurrency ?? BULK_CONCURRENCY,
    async (node) => {
      const group = plan.groups.get(sessionRowKey(node)) ?? [node];
      const store = host.store(node.serverId);
      try {
        if (!store) throw new Error("Host is disconnected.");
        hosts.add(node.serverId);
        // Another client may have removed it already; that is the outcome asked for.
        await store.deleteSession(node.session.id).catch((error: unknown) => {
          if (!isNotFound(error)) throw error;
        });
        outcome.succeeded.push(...group.map(sessionRowKey));
      } catch (error) {
        for (const member of group) outcome.failed.push({ key: sessionRowKey(member), title: title(member), message: messageOf(error) });
      }
      done += group.length;
      options.onProgress?.({ done, total: plan.selected });
    },
    options.signal,
  );
  outcome.stopped = started < plan.roots.length;
  await refreshHosts(host, hosts);
  return outcome;
}

/**
 * Restores a session and, as Restore on a row does, every archived child beneath it. A session that
 * cannot be restored takes what sits beneath it with it.
 */
export async function restoreBranch(
  host: BulkHost,
  node: SessionNode,
  touched: Set<string>,
  failures: Map<string, unknown>,
): Promise<void> {
  const store = host.store(node.serverId);
  try {
    if (!store) throw new Error("Host is disconnected.");
    touched.add(node.serverId);
    await store.unarchive(node.session.id);
  } catch (error) {
    failBranch(node, error, failures);
    return;
  }
  for (const child of node.children) await restoreBranch(host, child, touched, failures);
}
function failBranch(node: SessionNode, error: unknown, failures: Map<string, unknown>) {
  failures.set(sessionRowKey(node), error);
  for (const child of node.children) failBranch(child, error, failures);
}

export async function runUnarchive(nodes: readonly SessionNode[], host: BulkHost, options: BulkRunOptions = {}): Promise<BulkOutcome> {
  const outcome = emptyOutcome("unarchive", nodes.length);
  const archived = nodes.filter((node) => node.session.time.archived);
  for (const node of nodes)
    if (!node.session.time.archived) outcome.skipped.push({ key: sessionRowKey(node), title: title(node), reason: "Not archived" });
  const roots = archived.filter((node) => !archived.some((other) => other !== node && containsSession(other, node)));
  let done = outcome.skipped.length;
  const hosts = new Set<string>();
  const started = await runPool(
    roots,
    options.concurrency ?? BULK_CONCURRENCY,
    async (node) => {
      const group = [node, ...archived.filter((entry) => entry !== node && containsSession(node, entry))];
      const failures = new Map<string, unknown>();
      await restoreBranch(host, node, hosts, failures);
      // Every session of the branch counts, selected or not: a child left archived is not a success.
      const selected = new Set(group.map(sessionRowKey));
      let childFailed = false;
      for (const member of [node, ...below(node)]) {
        const key = sessionRowKey(member);
        if (failures.has(key)) {
          outcome.failed.push({ key, title: title(member), message: messageOf(failures.get(key)) });
          if (!selected.has(key)) outcome.total++;
          childFailed = true;
        } else if (selected.has(key)) outcome.succeeded.push(key);
      }
      if (childFailed && !failures.has(sessionRowKey(node))) outcome.partial.push(sessionRowKey(node));
      done += group.length;
      options.onProgress?.({ done, total: nodes.length });
    },
    options.signal,
  );
  outcome.stopped = started < roots.length;
  await refreshHosts(host, hosts);
  return outcome;
}

export interface BulkRunOptions {
  signal?: AbortSignal;
  onProgress?: (progress: BulkProgress) => void;
  concurrency?: number;
}

function emptyOutcome(action: BulkAction, total: number): BulkOutcome {
  return { action, total, succeeded: [], failed: [], partial: [], skipped: [], stopped: false };
}

/** The native events update the replica; this settles hosts whose events were missed. */
async function refreshHosts(host: BulkHost, serverIds: ReadonlySet<string>) {
  await Promise.allSettled([...serverIds].map((serverId) => host.store(serverId)?.sync()));
}

/** One line for the result, naming what failed so a partial failure is never read as success. */
export function describeOutcome(outcome: BulkOutcome): string {
  const past = outcome.action === "delete" ? "Deleted" : "Unarchived";
  const parts = [`${past} ${plural(outcome.succeeded.length, "session", "sessions")}`];
  if (outcome.failed.length) parts.push(`${outcome.failed.length} failed`);
  if (outcome.skipped.length) parts.push(`${outcome.skipped.length} skipped`);
  if (outcome.stopped) parts.push("stopped before the rest");
  return parts.join(", ");
}

/** The single-row delete's confirmation, from a fresh inspection. */
export function singleDeleteConfirmation(node: SessionNode, counts: { descendants: number; running: number }, changed = false): ConfirmDialogInput {
  const count = counts.descendants;
  const running = counts.running;
  const scope = count
    ? `, all ${count} native descendant session${count === 1 ? "" : "s"} (${count + 1} sessions total), and all their messages? This includes archived sessions, even when they are not shown by the current filter.`
    : " and its messages? This session has no native child sessions.";
  const warning = running ? ` ${running} session${running === 1 ? " is" : "s are"} currently running.` : "";
  return {
    title: "Delete session?",
    confirmLabel: "Delete",
    destructive: true,
    message: `${changed ? CHANGED : ""}Permanently delete “${node.session.title ?? "Untitled session"}”${scope}${warning} This cannot be undone.`,
  };
}
