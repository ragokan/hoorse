// The session tree: native parent/child nesting, hidden sessions and cycle breaking. `serverId` is
// the host id here (`HostStore.id`).
import type { SessionInfo } from "../types";
import { ownedSideChats } from "./status";

export interface SessionTreeHost {
  serverId: string;
  catalog: readonly SessionInfo[];
}

export interface SessionNode {
  serverId: string;
  session: SessionInfo;
  children: SessionNode[];
  /** Set when the tree nests this node under a parent, which is always on the same host. */
  parentServerId?: string;
  /** A sidebar row can omit children visually without dropping their status ancestry. */
  statusSource?: SessionNode;
}

const EMPTY: readonly SessionInfo[] = [];

interface TreeOptions {
  archived?: boolean;
  keepSideChats?: boolean;
}

export function archivedSessions(hosts: readonly SessionTreeHost[]): SessionNode[] {
  return projectSessionTree(hosts, { archived: true });
}

/** Makes the newest member of each parent cycle a root. */
function cutCycles(newestFirst: readonly SessionInfo[], parents: Map<SessionInfo, SessionInfo>) {
  const settled = new Set<SessionInfo>();
  for (const start of newestFirst) {
    // Every member of a cycle has a grandparent, so a tree of roots and children walks nothing.
    if (!parents.has(parents.get(start)!)) continue;
    const path = new Set<SessionInfo>();
    let current: SessionInfo | undefined = start;
    while (current && !settled.has(current) && !path.has(current)) {
      path.add(current);
      current = parents.get(current);
    }
    if (current && path.has(current)) {
      const members = [...path];
      const cycle = new Set(members.slice(members.indexOf(current)));
      parents.delete(newestFirst.find((session) => cycle.has(session))!);
    }
    for (const session of path) settled.add(session);
  }
}

/** One host's roots, reusing the nodes of `held` whose session and subtree did not change; `next` receives every node. */
function projectHost(
  { serverId, catalog }: SessionTreeHost,
  options: TreeOptions,
  held: ReadonlyMap<string, SessionNode>,
  next: Map<string, SessionNode>,
): SessionNode[] {
  const byId = new Map<string, SessionInfo>();
  const hidden = new Set<string>();
  for (const session of catalog) {
    byId.set(session.id, session);
    if (!options.keepSideChats) for (const id of ownedSideChats(session)) hidden.add(id);
  }
  const newestFirst = [...byId.values()].sort((a, b) => b.time.updated - a.time.updated);
  const parents = new Map<SessionInfo, SessionInfo>();
  for (const session of newestFirst) {
    const parent = session.parentID ? byId.get(session.parentID) : undefined;
    if (parent && parent !== session) parents.set(session, parent);
  }
  cutCycles(newestFirst, parents);

  const listed = newestFirst.filter((session) => Boolean(session.time.archived) === Boolean(options.archived) && !hidden.has(session.id));
  const children = new Map<SessionInfo, SessionInfo[]>();
  for (const session of listed) {
    const parent = parents.get(session);
    const siblings = parent && children.get(parent);
    if (siblings) siblings.push(session);
    else if (parent) children.set(parent, [session]);
  }
  const claim = (session: SessionInfo): SessionNode => {
    const { id } = session;
    const nodes: SessionNode[] = [];
    for (const child of children.get(session) ?? EMPTY) if (!next.has(child.id)) nodes.push(claim(child));
    const old = held.get(id);
    const same = old && sameElements(old.children, nodes);
    const nested = parents.has(session);
    const node: SessionNode =
      same && old.session === session && nodeNested(old) === nested
        ? old
        : { serverId, session, children: same ? old.children : nodes, ...(nested ? { parentServerId: serverId } : {}) };
    next.set(id, node);
    return node;
  };
  // What a hidden or archived parent holds is reached from no root, so it is left out with it.
  const roots = listed.filter((session) => !parents.has(session)).map(claim);
  if (!options.archived) return roots;
  // An archived session of an open parent is a root of the archived list, unless a Side chat holds it.
  const inSideChat = (session: SessionInfo): boolean => {
    const parent = parents.get(session);
    return parent !== undefined && (hidden.has(parent.id) || inSideChat(parent));
  };
  for (const session of listed) if (!next.has(session.id) && !inSideChat(session)) roots.push(claim(session));
  return roots;
}

/** Several hosts' roots as one list, newest-updated first; a root that kept its parent (an archived child) comes after the others. */
export function mergeRoots(trees: readonly SessionNode[][]): SessionNode[] {
  if (trees.length === 1) return trees[0]!;
  return trees
    .flat()
    .sort((a, b) => Number(nodeNested(a)) - Number(nodeNested(b)) || b.session.time.updated - a.session.time.updated);
}

/**
 * The sidebar's session tree: roots newest-updated first, children nested under their native
 * parent on the same host. Archived sessions (and their descendants) and Side chats are hidden;
 * `{ archived: true }` lists only archived ones instead.
 */
export function projectSessionTree(hosts: readonly SessionTreeHost[], options: TreeOptions = {}): SessionNode[] {
  return mergeRoots(hosts.map((host) => projectHost(host, options, new Map(), new Map())));
}

/** Whether two lists hold the same objects in the same order. */
export function sameElements<Value>(left: readonly Value[] | undefined, right: readonly Value[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let at = 0; at < left.length; at++) if (!Object.is(left[at], right[at])) return false;
  return true;
}

/**
 * One host's `projectSessionTree` for a reader that projects again on every catalog change. A node, and
 * its children array, stays the same object while its session and everything under it are unchanged, so a
 * row rendered from it keeps its props; the roots array stays the same while every root does.
 */
export function createSessionTreeProjection(serverId: string): (catalog: readonly SessionInfo[]) => SessionNode[] {
  let projected: readonly SessionInfo[] | undefined;
  let nodes = new Map<string, SessionNode>();
  let roots: SessionNode[] = [];
  return (catalog) => {
    if (catalog === projected) return roots;
    const next = new Map<string, SessionNode>();
    const built = projectHost({ serverId, catalog }, {}, nodes, next);
    projected = catalog;
    nodes = next;
    if (!sameElements(roots, built)) roots = built;
    return roots;
  };
}

// ---- row-projection.ts, projects/groups.ts (missing folders) ----

export interface SidebarFolderIdentity {
  directory: string;
  projectID: string;
}

export function sameFolderIdentity(a: SidebarFolderIdentity | null | undefined, b: SidebarFolderIdentity | null | undefined): boolean {
  if (a === b) return true;
  return !!a && !!b && a.directory === b.directory && a.projectID === b.projectID;
}

export function folderIdentityKey(serverId: string, directory: string) {
  return JSON.stringify([serverId, directory]);
}

const folderKeyCache = new WeakMap<SessionNode, string>();
/** `folderIdentityKey` for a tree node, kept per node object across projections. */
export function nodeFolderKey(node: SessionNode): string {
  let key = folderKeyCache.get(node);
  if (key === undefined) {
    key = folderIdentityKey(node.serverId, node.session.location.directory);
    folderKeyCache.set(node, key);
  }
  return key;
}

/** One request per distinct (host, folder) of the non-archived sessions in the tree. */
export function folderIdentityRequests(nodes: readonly SessionNode[]): [string, { serverId: string; directory: string }][] {
  const unique = new Map<string, { serverId: string; directory: string }>();
  const visit = (entries: readonly SessionNode[]) => {
    for (const node of entries) {
      if (!node.session.time.archived) {
        const { directory } = node.session.location;
        unique.set(nodeFolderKey(node), { serverId: node.serverId, directory });
      }
      visit(node.children);
    }
  };
  visit(nodes);
  return [...unique.entries()];
}

/**
 * Hides rows whose folder identity is still being read,
 * so a row does not appear and then move or vanish. `pending` holds `folderIdentityKey`s.
 */
export function resolvedFolderNodes(nodes: readonly SessionNode[], pending: ReadonlySet<string>): SessionNode[] {
  return nodes.flatMap((node) => {
    if (pending.has(nodeFolderKey(node))) return [];
    const children = resolvedFolderNodes(node.children, pending);
    return [sameElements(children, node.children) ? node : { ...node, children }];
  });
}

/**
 * Hides only confirmed-missing folders (identity null), keeping every row of a missing folder
 * that still needs attention. A hidden row's
 * children are promoted.
 */
export function filterMissingFolderNodes(
  nodes: readonly SessionNode[],
  identities: ReadonlyMap<string, SidebarFolderIdentity | null>,
  needsInput: (node: SessionNode) => boolean,
): SessionNode[] {
  const actionable = new Set<string>();
  const collect = (entries: readonly SessionNode[]) => {
    for (const node of entries) {
      if (needsInput(node)) actionable.add(nodeFolderKey(node));
      collect(node.children);
    }
  };
  collect(nodes);
  const visit = (entries: readonly SessionNode[]): SessionNode[] =>
    entries.flatMap((node) => {
      const children = visit(node.children);
      const key = nodeFolderKey(node);
      if (identities.get(key) === null && !actionable.has(key)) return children;
      return [shownRows(node, children)];
    });
  return visit(nodes);
}

/**
 * A projection's rows, each listing a node over its children.
 * A row is the same object as the last one this projection made for that node while its children
 * are, so projecting an unchanged tree again re-renders no row. Each projection keeps its own: two
 * passes over the same node with different children would otherwise replace each other's row on
 * every catalog change.
 */
export function createRowNodes(): (node: SessionNode, children: SessionNode[]) => SessionNode {
  const rows = new WeakMap<SessionNode, SessionNode>();
  return (node, children) => {
    const held = rows.get(node);
    if (held && sameElements(held.children, children)) return held;
    const row = { ...node, children, statusSource: sidebarRowSource(node) };
    rows.set(node, row);
    return row;
  };
}

const sidebarRows = createRowNodes();
const shownRows = createRowNodes();

/**
 * The sidebar lists root sessions only. A child, in
 * its parent's folder or another, opens from its parent's subagent tree; its status still rolls up
 * through `statusSource`, the full node. A row stays the same object while its node does.
 */
export function projectSidebarRows(nodes: readonly SessionNode[]): SessionNode[] {
  return nodes.map((node) => sidebarRows(node, []));
}

export function sidebarRowSource(node: SessionNode): SessionNode {
  return node.statusSource ?? node;
}

/** A shown parent owns the child's read state while still surfacing work and human input. */
export function nodeNested(node: Pick<SessionNode, "parentServerId">): boolean {
  return node.parentServerId !== undefined;
}