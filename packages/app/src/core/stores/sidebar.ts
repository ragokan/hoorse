// The sidebar: the status-group model over the hosts' projects: project building, missing-folder
// rows, rolled-up display and quietness buckets, folder identities, and Mark as done (which needs a
// quiet subtree). The view is fixed: Status grouping, newest first, every host and project.
import { Storage, computed, signal, type Accessor } from "nsh";
import { compareText } from "../collate";
import type { HostStore } from "./host-store";
import { selectHostBadges, type HostBadgeModel } from "../hosts/appearance";
import type { SessionInfo } from "../types";
import {
  compareProjects,
  compareSessions,
  groupProjectSessions,
  projectColorKey,
  projectOptions,
  projectIconDataUriFor,
  resolveHostProjectPresentations,
  sidebarProjectFolderKey,
  sidebarProjectKey,
} from "../model/projects";
import {
  filterMissingFolderNodes,
  folderIdentityRequests,
  createSessionTreeProjection,
  nodeFolderKey,
  nodeNested,
  projectSessionTree,
  projectSidebarRows,
  resolvedFolderNodes,
  sameElements,
  sidebarRowSource,
  type SessionNode,
  type SidebarFolderIdentity,
} from "../model/tree";
import {
  STATUS_GROUP_ORDER,
  STATUS_LABELS,
  mostUrgentSessionStatus,
  nodeOwnBucket,
  nodeOwnQuietness,
  rollupSessionStatus,
  statusIconModel,
  type StatusBucket,
  type StatusModel,
  workNeedsUser,
} from "../model/status";

const PREFS_KEY = "core.sidebar.v1";

/** Groups that start collapsed on every launch: only Done. A tap flips the state for the rest of the run. */
const DEFAULT_COLLAPSED: Readonly<Record<string, boolean>> = { "status:done": true };

/**
 * The sidebar's memory-only state: which status groups are collapsed. Done starts collapsed; every other group starts
 * open. It once saved the view too (grouping, sort, filters, manual order, under `core.sidebar.v1`); loading clears
 * what an older version left there.
 */
export class SidebarPrefs {
  private readonly collapsedSignal = signal<Readonly<Record<string, boolean>>>({});
  private readonly readySignal = signal(false);
  readonly loaded: Promise<void>;

  /** `persist` false (tests, fixtures) touches no Storage. */
  constructor(persist = true) {
    this.loaded = persist ? this.load() : Promise.resolve().then(() => this.readySignal.set(true));
  }

  readonly ready: Accessor<boolean> = () => this.readySignal();
  /** The effective state: the user's choice this run, else the key's default (Done is collapsed). */
  collapsed(key: string): boolean {
    return this.collapsedSignal()[key] ?? DEFAULT_COLLAPSED[key] ?? false;
  }
  toggleCollapsed(key: string) {
    this.collapsedSignal.update((map) => ({ ...map, [key]: !(map[key] ?? DEFAULT_COLLAPSED[key] ?? false) }));
  }

  private async load() {
    try {
      await Storage.removeItem(PREFS_KEY);
    } catch (error) {
      console.error("[core] could not clear the old sidebar preferences", error);
    }
    this.readySignal.set(true);
  }
}

export interface SidebarProject {
  id: string;
  /** Stable key: `[hostId, "folder", directory]` for a known project, else `[hostId, projectID]`. */
  key: string;
  /** The host id (the app's `serverId`). */
  serverId: string;
  name: string;
  directory: string;
  iconDataUri: string | null;
  /** The picked colour (a host palette name) resolved across hosts by project name; undefined for Default (name-derived). */
  iconColor?: string;
  /** Whether the resolved presentation is a picked image (so the picker marks Image… selected). */
  iconOverride: boolean;
  /** Sidebar rows: root sessions only, each without children; `statusSource` is the full node for the rollup. */
  nodes: SessionNode[];
}

/** Status grouping's first group (`SidebarStatusGroupKey`): the host's pinned chats, each with its own status badge. */
export type SidebarStatusGroupKey = StatusBucket | "pinned";

export interface SidebarStatusGroup {
  key: SidebarStatusGroupKey;
  label: string;
  nodes: SessionNode[];
}

export interface PinnedSplit {
  /** Pinned rows, the newest pin first, each keeping its own status. */
  pinned: SessionNode[];
  /** Every other row, in the order it already had. */
  rest: SessionNode[];
}

/**
 * Hoists pinned chats above the rest, whatever their status or grouping.
 * `pinnedAt` is the host's (`HostStore.sessionPinnedAt`); an archived session is never pinned, so a pin
 * the daemon has not cleared yet cannot keep an archived row in the list.
 */
export function splitPinned(
  nodes: readonly SessionNode[],
  pinnedAt: (node: SessionNode) => number | null,
): PinnedSplit {
  const pinned: { node: SessionNode; at: number }[] = [];
  const rest: SessionNode[] = [];
  for (const node of nodes) {
    const at = pinnedAt(node);
    if (at === null) rest.push(node);
    else pinned.push({ node, at });
  }
  pinned.sort((a, b) => b.at - a.at || compareText(a.node.session.id, b.node.session.id));
  return { pinned: pinned.map((entry) => entry.node), rest };
}

/** Folder identities for the sidebar (see `buildSidebarFolders`). */
export interface SidebarFolders {
  /** By `folderIdentityKey(hostId, directory)`: the physical folder, or null when it is gone. */
  identities: ReadonlyMap<string, SidebarFolderIdentity | null>;
  /** Folders whose rows wait for their identity (at most `FOLDER_HOLD_MS`). */
  pending: ReadonlySet<string>;
  /** Whether a row in a missing folder still needs attention (kept visible). */
  needsAttention(node: SessionNode): boolean;
  /** Whether any folder's identity is null (missing). */
  hasMissing: boolean;
}

/**
 * The pure part of the sidebar model, for tests: hosts → projects. Pinned chats leave their
 * project for the pinned rows above every group, so each is listed once; the project keeps its header
 * (its New session row stays reachable, as for any empty project). `pinned` is that list.
 */
export function buildSidebarProjects(
  hosts: readonly HostStore[],
  nodes: readonly SessionNode[] = sessionTree(hosts),
  folders?: SidebarFolders,
  pinnedAt: (node: SessionNode) => number | null = () => null,
) {
  if (folders) {
    // Rows wait for their folder's identity, then rows of confirmed-missing folders go away
    // unless they still need attention.
    if (folders.pending.size) nodes = resolvedFolderNodes(nodes, folders.pending);
    if (folders.hasMissing)
      nodes = filterMissingFolderNodes(nodes, folders.identities, folders.needsAttention);
  }
  const nodesByHost = new Map<string, SessionNode[]>();
  for (const node of nodes) {
    const list = nodesByHost.get(node.serverId);
    if (list) list.push(node);
    else nodesByHost.set(node.serverId, [node]);
  }
  // One picked presentation (colour + image) per project name across every host: newest update wins, clears included.
  const presentations = resolveHostProjectPresentations(hosts);
  const allProjects: SidebarProject[] = hosts.flatMap((host) => {
    const status = host.link.status();
    // Like the app's placement holds: no rows while a host connects or before its snapshot.
    if (status === "idle" || status === "connecting" || (status === "online" && host.phase() !== "ready")) return [];
    if (host.phase() === "disconnected" && host.sessions().length === 0) return [];
    const controlFolder = host.controlFolder();
    const projects = controlFolder ? projectOptions(host.projects(), controlFolder) : [];
    const byID = new Map(projects.map((project) => [project.id, project]));
    return groupProjectSessions({
      projects,
      nodes: nodesByHost.get(host.id) ?? [],
      hidden: host.hiddenProjectIDs(),
    }).map((group) => {
      const project = byID.get(group.id);
      const presentation = presentations.get(projectColorKey(group.name));
      const folderKeyed = project && group.id !== "global" && group.directory;
      return {
        ...group,
        key: folderKeyed ? sidebarProjectFolderKey(host.id, group.directory) : sidebarProjectKey(host.id, group.id),
        serverId: host.id,
        iconDataUri: project ? projectIconDataUriFor(project, presentation) : null,
        iconColor: presentation?.color,
        iconOverride: presentation?.image != null,
      };
    });
  });
  allProjects.sort(compareProjects);
  for (const project of allProjects) project.nodes.sort(compareSessions);
  const projects = allProjects.map((project) => ({ ...project, nodes: projectSidebarRows(project.nodes) }));
  // A pinned chat leaves its project for the pinned rows above every group, so it is listed once.
  const pinned = splitPinned(projects.flatMap((project) => project.nodes), pinnedAt).pinned;
  if (pinned.length) {
    const pinnedSet = new Set(pinned);
    for (const project of projects) project.nodes = project.nodes.filter((node) => !pinnedSet.has(node));
  }
  return { allProjects, projects, pinned };
}

function treeHosts(hosts: readonly HostStore[]) {
  return hosts.map((host) => ({
    serverId: host.id,
    catalog: host.sessions() as SessionInfo[],
  }));
}

/** The session tree over every host. */
export function sessionTree(hosts: readonly HostStore[]): SessionNode[] {
  return projectSessionTree(treeHosts(hosts));
}

/**
 * Rolled-up buckets of every node under `roots` (keyed by the row's status source). `quietness`
 * rolls up the buckets that decide Mark as done (no usage-limit or nested-failure warnings).
 */
export function rollupBuckets(
  hosts: readonly HostStore[],
  roots: readonly SessionNode[],
  purpose: "display" | "quietness" = "display",
) {
  const byId = new Map(hosts.map((host) => [host.id, host]));
  const buckets = new Map<SessionNode, StatusBucket>();
  // What each row rolls up to its parent: a nested child's open needs_user item is its own, so it stays out.
  const rolled = new Map<SessionNode, StatusBucket>();
  const visit = (row: SessionNode, parent?: SessionNode): StatusBucket => {
    const node = sidebarRowSource(row);
    const known = rolled.get(node);
    if (known) return known;
    const host = byId.get(node.serverId);
    const connected = !!host?.connected();
    const nested =
      nodeNested(node) ||
      Boolean(
        node.session.parentID && parent?.serverId === node.serverId && parent.session.id === node.session.parentID,
      );
    const sources = host?.statusSources(node.session.id);
    const own = !host || !sources
      ? "unknown"
      : purpose === "quietness"
        ? nodeOwnQuietness(node.session, nested, sources)
        : nodeOwnBucket(node.session, nested, sources);
    const up =
      purpose === "display" && nested && sources && workNeedsUser(node.session)
        ? nodeOwnBucket(node.session, nested, { ...sources, countNeedsUser: false })
        : own;
    const children = node.children.map((child) => visit(child, node));
    buckets.set(node, connected ? rollupSessionStatus(own, children) : "unknown");
    const bucket = connected ? rollupSessionStatus(up, children) : "unknown";
    rolled.set(node, bucket);
    return bucket;
  };
  for (const root of roots) visit(root);
  return buckets;
}

/**
 * Every host's row badge: from each host's appearance on this device
 * and whether it is this machine's daemon (the local entry, or a host whose serverId is the local
 * daemon's). Hosts without a badge are absent. `enabled` is the caller's own "off".
 */
export function hostBadges(hosts: readonly HostStore[], enabled: boolean): ReadonlyMap<string, HostBadgeModel> {
  const byId = new Map(hosts.map((host) => [host.id, host]));
  return selectHostBadges({
    hosts: hosts.map((host) => {
      const entry = host.entry();
      return { id: host.id, label: host.name(), ...(entry.appearance ? { appearance: entry.appearance } : {}) };
    }),
    isLocalHost: (id) => {
      const host = byId.get(id);
      return !!host && (host.entry().kind === "local" || host.isLocal());
    },
    enabled,
  });
}

/**
 * One row's rolled-up quietness without a sidebar model (session-actions.ts
 * `useProjectStatus([node], true, "quietness")`): "idle" when it and its whole subtree are quiet.
 * History rows and menus use it; `SidebarModel.quietness` is the same for sidebar rows.
 */
export function nodeQuietness(hosts: readonly HostStore[], node: SessionNode): StatusBucket {
  const source = sidebarRowSource(node);
  return rollupBuckets(hosts, [source], "quietness").get(source) ?? "unknown";
}

/**
 * Whether "Mark as done" applies to a row without a sidebar model (session-actions.ts
 * `canMarkDone`): the session allows it (`HostStore.canMarkDone`) and its subtree is quiet.
 */
export function canMarkNodeDone(hosts: readonly HostStore[], node: SessionNode): boolean {
  const source = sidebarRowSource(node);
  const host = hosts.find((entry) => entry.id === source.serverId);
  return !!host && host.canMarkDone(source.session.id, nodeNested(source)) && nodeQuietness(hosts, node) === "idle";
}

/**
 * The sidebar's folder identities: each (host, folder) of the tree resolved by its host, rows held
 * while unresolved, and the attention rule for rows in missing folders. `memory` keeps each such
 * row's last answer across reconnects (a row must not come back only because its status reads
 * Unknown); pass the same map each time.
 */
export function buildSidebarFolders(
  hosts: readonly HostStore[],
  tree: readonly SessionNode[],
  memory: Map<string, boolean> = new Map(),
): SidebarFolders {
  const byId = new Map(hosts.map((host) => [host.id, host]));
  const identities = new Map<string, SidebarFolderIdentity | null>();
  const pending = new Set<string>();
  let hasMissing = false;
  for (const [key, { serverId, directory }] of folderIdentityRequests(tree)) {
    const host = byId.get(serverId);
    if (!host) continue;
    const identity = host.folderIdentity(directory);
    if (identity !== undefined) {
      identities.set(key, identity);
      if (identity === null) hasMissing = true;
    } else if (host.folderPending(directory)) pending.add(key);
  }
  if (!hasMissing) {
    memory.clear();
    return { identities, pending, needsAttention: () => false, hasMissing };
  }
  const buckets = rollupBuckets(hosts, tree);
  const current = new Map<string, boolean>();
  const attention = new Map<string, boolean>();
  const visit = (entries: readonly SessionNode[]) => {
    for (const node of entries) {
      if (identities.get(nodeFolderKey(node)) === null) {
        const id = nodeRowKey(node);
        const bucket = buckets.get(sidebarRowSource(node)) ?? "unknown";
        const input = byId.get(node.serverId)?.sessionNeedsInput(node.session.id) ?? false;
        const previous = memory.get(id);
        if (bucket === "unknown" && !input) {
          if (previous !== undefined) current.set(id, previous);
          attention.set(id, previous ?? false);
        } else {
          const actionable = input || (bucket !== "idle" && bucket !== "done");
          current.set(id, actionable);
          attention.set(id, actionable);
        }
      }
      visit(node.children);
    }
  };
  visit(tree);
  memory.clear();
  for (const [id, value] of current) memory.set(id, value);
  return { identities, pending, needsAttention: (node) => attention.get(nodeRowKey(node)) ?? false, hasMissing };
}

const rowKeyCache = new WeakMap<SessionNode, string>();
function nodeRowKey(node: SessionNode): string {
  let key = rowKeyCache.get(node);
  if (key === undefined) {
    key = JSON.stringify([node.serverId, node.session.id, node.session.location.directory]);
    rowKeyCache.set(node, key);
  }
  return key;
}

/**
 * Status groups ("status" mode): rows grouped by rolled-up bucket, most recent activity first. Pinned rows
 * keep their own status badge, so they form one "Pinned" group above the status groups; it is absent while
 * there are none.
 */
export function buildStatusGroups(
  roots: readonly SessionNode[],
  bucket: (node: SessionNode) => StatusBucket,
  pinned: readonly SessionNode[] = [],
): SidebarStatusGroup[] {
  const byKey = new Map<StatusBucket, SessionNode[]>();
  for (const node of roots) {
    const key = bucket(node);
    const nodes = byKey.get(key);
    if (nodes) nodes.push(node);
    else byKey.set(key, [node]);
  }
  const groups: SidebarStatusGroup[] = [];
  for (const key of STATUS_GROUP_ORDER) {
    const nodes = byKey.get(key);
    if (!nodes) continue;
    nodes.sort(
      (a, b) =>
        (b.session.time.busy ?? b.session.time.idle ?? b.session.time.created) -
        (a.session.time.busy ?? a.session.time.idle ?? a.session.time.created),
    );
    groups.push({ key, label: STATUS_LABELS[key], nodes });
  }
  return pinned.length ? [{ key: "pinned", label: "Pinned", nodes: [...pinned] }, ...groups] : groups;
}

export interface SidebarModel {
  /** Every visible session as a tree (all hosts); unchanged nodes stay the same objects. */
  tree: Accessor<SessionNode[]>;
  /** Every project the hosts list, sorted, with its sessions as a tree. */
  allProjects: Accessor<SidebarProject[]>;
  /** The same projects, sorted; `nodes` are sidebar rows (root sessions, no children, pinned chats left out). */
  projects: Accessor<SidebarProject[]>;
  /**
   * The hosts' pinned chats, the newest pin first, listed above every status group.
   * Empty where no host keeps pins or none are set.
   */
  pinned: Accessor<SessionNode[]>;
  canMovePin(node: SessionNode, direction: "above" | "below"): boolean;
  movePin(node: SessionNode, direction: "above" | "below"): Promise<void>;
  /** The status groups, the pinned chats' group first while there are any. */
  statusGroups: Accessor<SidebarStatusGroup[]>;
  /** A row's rolled-up bucket (a parent waits on running children, and so on). */
  bucket(node: SessionNode): StatusBucket;
  /** A row's badge model (label/icon/tone) for its rolled-up bucket. */
  model(node: SessionNode): StatusModel;
  /** The most urgent bucket among rows (a project's or group's badge). */
  rollup(nodes: readonly SessionNode[]): StatusBucket | null;
  /** A row's rolled-up quietness: "idle" when it and its subtree are quiet. */
  quietness(node: SessionNode): StatusBucket;
  /** Whether "Mark as done" applies to a row: the session allows it and its subtree is quiet. */
  canMarkDone(node: SessionNode): boolean;
  /** Folder identities and held rows (rows wait for their folder's identity; missing folders hide rows). */
  folders: Accessor<SidebarFolders>;
}

function nodeKey(node: SessionNode) {
  return `${node.serverId}\u0000${node.session.id}`;
}

/** Looks a node up by object, then by host and session (a tree node or a row copy both work). */
function bucketLookup(buckets: Map<SessionNode, StatusBucket>) {
  let byKey: Map<string, StatusBucket> | undefined;
  return (node: SessionNode): StatusBucket => {
    const source = sidebarRowSource(node);
    const direct = buckets.get(source);
    if (direct !== undefined) return direct;
    byKey ??= new Map([...buckets].map(([entry, bucket]) => [nodeKey(entry), bucket]));
    return byKey.get(nodeKey(source)) ?? "unknown";
  };
}

/**
 * The sidebar model. Call it in a component body: its computed values belong to that component.
 */
export function createSidebarModel(core: { hosts: Accessor<HostStore[]>; sidebar: SidebarPrefs }): SidebarModel {
  const prefs = core.sidebar;
  // Unchanged nodes stay the same objects across catalog changes (`createSessionTreeProjection`), and
  // so do their rows: an unchanged catalog re-renders no row.
  const project = createSessionTreeProjection();
  const tree = computed(() => project(treeHosts(core.hosts())));
  const folderMemory = new Map<string, boolean>();
  const folders = computed(() => buildSidebarFolders(core.hosts(), tree(), folderMemory));
  // Read each host's marks so an updated pin re-projects its row.
  const hostsById = computed(() => new Map(core.hosts().map((host) => [host.id, host])));
  const pinnedAt = (node: SessionNode): number | null => {
    const source = sidebarRowSource(node);
    return hostsById().get(source.serverId)?.sessionPinnedAt(source.session.id) ?? null;
  };
  const built = computed(() =>
    prefs.ready()
      ? buildSidebarProjects(core.hosts(), tree(), folders(), pinnedAt)
      : { allProjects: [], projects: [], pinned: [] },
  );
  const projects = computed(() => built().projects);
  // The same array while it names the same rows, so a catalog change rebuilds neither the pinned group nor
  // the list's lines.
  const pinned = computed(() => built().pinned, { equals: sameElements });
  // The neighbouring row may belong to another daemon. Normally only the selected pin
  // needs a new time, halfway between its new neighbours. If two times tie or round
  // together, make room by spreading the writable run around the insertion.
  function pinMove(node: SessionNode, direction: "above" | "below") {
    const pins = pinned();
    const from = pins.indexOf(node);
    const to = from + (direction === "above" ? -1 : 1);
    const host = (row: SessionNode) => hostsById().get(row.serverId);
    if (from < 0 || !pins[to] || !host(node)?.pinMoveSupported()) return null;
    const rows = [...pins];
    [rows[from], rows[to]] = [rows[to]!, node];
    let start = to;
    let end = to;
    for (;;) {
      const upper = rows[start - 1];
      const lower = rows[end + 1];
      const low = lower ? pinnedAt(lower)! : 0;
      const high = upper ? pinnedAt(upper)! : low + end - start + 2;
      const step = (high - low) / (end - start + 2);
      if (step > Number.EPSILON * high) {
        return rows.slice(start, end + 1).map((row, i) => ({
          host: host(row)!,
          id: row.session.id,
          at: high - step * (i + 1),
        }));
      }
      if (upper && host(upper)?.pinMoveSupported()) start--;
      else if (lower && host(lower)?.pinMoveSupported()) end++;
      else return null;
    }
  }

  // Pinned rows keep their own status badge, so they are bucketed with the rest.
  const rows = computed(() => [...pinned(), ...projects().flatMap((project) => project.nodes)]);
  const buckets = computed(() => bucketLookup(rollupBuckets(core.hosts(), rows())));
  const bucket = (node: SessionNode): StatusBucket => buckets()(node);
  const quietBuckets = computed(() => bucketLookup(rollupBuckets(core.hosts(), rows(), "quietness")));
  const quietness = (node: SessionNode): StatusBucket => quietBuckets()(node);
  const statusGroups = computed(() =>
    buildStatusGroups(projects().flatMap((project) => project.nodes), bucket, pinned()),
  );
  return {
    tree,
    allProjects: () => built().allProjects,
    projects,
    pinned,
    canMovePin: (node, direction) => pinMove(node, direction) !== null,
    async movePin(node, direction) {
      const moves = pinMove(node, direction);
      if (moves) await Promise.all(moves.map(({ host, id, at }) => host.movePin(id, at)));
    },
    statusGroups,
    bucket,
    // A row's model is `subtreeStatus ? statusIconModel(subtreeStatus) : ownModel`, and a row's
    // subtree status always exists.
    model: (node) => statusIconModel(bucket(node)),
    rollup: (nodes) => mostUrgentSessionStatus(nodes.map(bucket)),
    quietness,
    canMarkDone(node) {
      const source = sidebarRowSource(node);
      const host = core.hosts().find((entry) => entry.id === source.serverId);
      return !!host && host.canMarkDone(source.session.id, nodeNested(source)) && quietness(node) === "idle";
    },
    folders: () => folders(),
  };
}
