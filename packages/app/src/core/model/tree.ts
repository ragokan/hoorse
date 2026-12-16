// The session tree: native parent/child nesting, hidden sessions and cycle breaking. `serverId` is
// the host id here (`HostStore.id`).
import type { SessionInfo } from "../types";
import { ownedSideChats } from "./status";

export interface SessionEdge {
  parentSessionID: string;
  sessionID: string;
  operationID?: string;
}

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

export function archivedSessions(hosts: readonly SessionTreeHost[]): SessionNode[] {
  return projectSessionTree(hosts, { archived: true });
}

function hiddenFromTree(session: SessionInfo, archived: boolean | undefined, sideChats: ReadonlySet<string>) {
  return (!archived && Boolean(session.time.archived)) || sideChats.has(session.id);
}

function sideChatsToHide(host: SessionTreeHost, keep: boolean | undefined): ReadonlySet<string> {
  return new Set(keep ? [] : host.catalog.flatMap(ownedSideChats));
}

function placeUnder(node: SessionNode, parent: SessionNode) {
  node.parentServerId = parent.serverId;
}

const nodeKey = (serverId: string, sessionID: string | undefined) => `${serverId}\u0000${sessionID ?? ""}`;

/** Every session's native parent, and whether a session is hidden (a cycle's newest member roots it). */
function relate(hosts: readonly SessionTreeHost[], options: { archived?: boolean; keepSideChats?: boolean }) {
  const nodes = new Map<string, SessionNode>();
  const directHidden = new Set<SessionNode>();
  for (const host of hosts) {
    const sideChats = sideChatsToHide(host, options.keepSideChats);
    for (const session of host.catalog) {
      const id = nodeKey(host.serverId, session.id);
      const node: SessionNode = { serverId: host.serverId, session, children: [] };
      if (hiddenFromTree(session, options.archived, sideChats)) directHidden.add(node);
      nodes.set(id, node);
    }
  }
  const parents = new Map<SessionNode, SessionNode>();
  for (const node of nodes.values()) {
    const parent = node.session.parentID ? nodes.get(nodeKey(node.serverId, node.session.parentID)) : undefined;
    if (parent && parent !== node) parents.set(node, parent);
  }
  const recent = [...nodes.values()].sort((a, b) => b.session.time.updated - a.session.time.updated);
  const rank = new Map(recent.map((node, index) => [node, index]));
  const settled = new Set<SessionNode>();
  for (const start of recent) {
    const path: SessionNode[] = [];
    const onPath = new Set<SessionNode>();
    let current: SessionNode | undefined = start;
    while (current && !settled.has(current) && !onPath.has(current)) {
      path.push(current);
      onPath.add(current);
      current = parents.get(current);
    }
    if (current && onPath.has(current)) {
      const cycle = path.slice(path.indexOf(current));
      const root = cycle.reduce((best, node) => (rank.get(node)! < rank.get(best)! ? node : best));
      parents.delete(root);
    }
    path.forEach((node) => settled.add(node));
  }
  // Bottom-up with path compression: a parent's answer is reused by every descendant, and the
  // cycle pass above left parents a forest.
  const hiddenByNode = new Map<SessionNode, boolean>();
  function isHidden(node: SessionNode): boolean {
    const known = hiddenByNode.get(node);
    if (known !== undefined) return known;
    const path: SessionNode[] = [];
    let current: SessionNode | undefined = node;
    let result = false;
    while (current) {
      const cached = hiddenByNode.get(current);
      if (cached !== undefined) {
        result = cached;
        break;
      }
      if (directHidden.has(current)) {
        result = true;
        hiddenByNode.set(current, true);
        break;
      }
      path.push(current);
      current = parents.get(current);
    }
    for (const visited of path) hiddenByNode.set(visited, result);
    return result;
  }
  return { nodes, parents, isHidden };
}

/**
 * The sidebar's session tree: roots newest-updated first, children nested under their native
 * parent on the same host. Archived sessions (and their descendants) and Side chats are hidden;
 * `{ archived: true }` lists only archived ones instead.
 */
export function projectSessionTree(
  hosts: readonly SessionTreeHost[],
  options: { archived?: boolean; keepSideChats?: boolean } = {},
): SessionNode[] {
  const { nodes, parents, isHidden } = relate(hosts, options);
  for (const [node, parent] of parents) placeUnder(node, parent);
  const visible = [...nodes.values()].filter(
    (node) => !isHidden(node) && (!options.archived || Boolean(node.session.time.archived)),
  );
  visible.sort((a, b) => b.session.time.updated - a.session.time.updated);
  const children = new Map<SessionNode, SessionNode[]>();
  for (const node of visible) {
    const parent = parents.get(node);
    if (!parent) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(node);
    children.set(parent, siblings);
  }
  const claimed = new Set<SessionNode>();
  function claim(node: SessionNode): SessionNode {
    claimed.add(node);
    for (const child of children.get(node) ?? []) if (!claimed.has(child)) node.children.push(claim(child));
    return node;
  }
  const roots = visible.filter((node) => !parents.has(node)).map(claim);
  for (const node of visible) if (!claimed.has(node)) roots.push(claim(node));
  return roots;
}

type TreeOptions = Parameters<typeof projectSessionTree>[1];

/** Whether two lists hold the same objects in the same order. */
export function sameElements<Value>(left: readonly Value[] | undefined, right: readonly Value[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((value, index) => Object.is(value, right[index]));
}

function sameNode(held: SessionNode, next: SessionNode) {
  return (
    held.serverId === next.serverId &&
    held.session === next.session &&
    held.parentServerId === next.parentServerId &&
    held.statusSource === next.statusSource
  );
}

function shareNodes(nodes: readonly SessionNode[], previous: ReadonlyMap<string, SessionNode>, next: Map<string, SessionNode>): SessionNode[] {
  return nodes.map((node) => {
    const children = shareNodes(node.children, previous, next);
    const key = nodeKey(node.serverId, node.session.id);
    const held = previous.get(key);
    const sameChildren = held !== undefined && sameElements(held.children, children);
    const shared = held && sameChildren && sameNode(held, node) ? held : { ...node, children: held && sameChildren ? held.children : children };
    next.set(key, shared);
    return shared;
  });
}

/**
 * `projectSessionTree` for one reader that projects again on every catalog change (tree.ts
 * `createSessionTreeProjection`). A node, and its children array, stays the same object while its
 * session and everything under it are unchanged, so a row rendered from it keeps its props; the
 * roots array stays the same while every root does.
 */
export function createSessionTreeProjection(): (hosts: readonly SessionTreeHost[], options?: TreeOptions) => SessionNode[] {
  let previous = new Map<string, SessionNode>();
  let roots: SessionNode[] = [];
  return (hosts, options) => {
    const next = new Map<string, SessionNode>();
    const shared = shareNodes(projectSessionTree(hosts, options), previous, next);
    previous = next;
    if (!sameElements(roots, shared)) roots = shared;
    return roots;
  };
}

// ---- row-projection.ts, projects/groups.ts (missing folders) ----

export interface SidebarFolderIdentity {
  directory: string;
  projectID: string;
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