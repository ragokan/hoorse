// One host's session tree and statuses, worked out once per change for every reader: the sidebar, the Dock
// badge, the palette and the chat tabs. Both are kept while their inputs are, not in a `computed`: that
// belongs to the component that creates it, and runs on every write even while nobody reads it.
import {
  nodeOwnBucket,
  rollupSessionStatus,
  sessionActivity,
  settleActivities,
  subtreesWorking,
  withDescendants,
  type ActivityState,
  type SettlingActivity,
  type StatusBucket,
  type StatusSources,
} from "../model/status";
import { createSessionTreeProjection, nodeNested, sameElements, sidebarRowSource, type SessionNode } from "../model/tree";
import type { SessionInfo } from "../types";
import type { HostStore } from "./host-store";

interface StatusRow {
  session: SessionInfo;
  /** Its parent is in the catalog, so its unread stays on its own row, out of the Dock and folder counts. */
  nested: boolean;
  sources: StatusSources;
  activity: SettlingActivity;
  /** Its own buckets, filled as they are read. */
  own: { display?: StatusBucket; quietness?: StatusBucket };
  /** Only its record and the shared inputs can change it: it neither runs, owns a job nor waits for its usage limit. */
  steady: boolean;
}

interface Catalog {
  sessions: readonly SessionInfo[];
  ids: ReadonlySet<string>;
  /** Unarchived children by parent. */
  children: ReadonlyMap<string, readonly SessionInfo[]>;
}

/** A host's statuses at one moment. Rollups are worked out on first use and kept. */
export class StatusSnapshot {
  private readonly buckets = { display: new Map<SessionNode, StatusBucket>(), quietness: new Map<SessionNode, StatusBucket>() };
  private everySession: (ActivityState | null)[] | undefined;

  constructor(
    private readonly host: HostStore,
    private readonly catalog: Catalog,
    readonly rows: ReadonlyMap<string, StatusRow>,
  ) {}

  /**
   * A node's bucket rolled up over its children (a tree node, or a sidebar row of one). `display` is the row's
   * badge; `quietness` decides Mark as done, without usage-limit and nested-failure warnings.
   */
  bucket(row: SessionNode, purpose: "display" | "quietness" = "display"): StatusBucket {
    const node = sidebarRowSource(row);
    const known = this.buckets[purpose].get(node);
    if (known) return known;
    const { id } = node.session;
    const own = this.own(node, purpose);
    let bucket = own;
    if (node.children.length && this.host.connected()) bucket = rollupSessionStatus(own, node.children.map((child) => this.bucket(child, purpose)));
    // Only shell commands past their hold run below a finished turn: it reads Ready to review, as its push says.
    if (bucket === "waiting" && own === "attention" && !this.subtreeWorking(id)) bucket = "attention";
    this.buckets[purpose].set(node, bucket);
    return bucket;
  }

  private own(node: SessionNode, purpose: "display" | "quietness"): StatusBucket {
    const row = this.rows.get(node.session.id);
    const nested = nodeNested(node);
    // The root of a parent cycle has a parent in the catalog, but none in the tree.
    const kept = row?.nested === nested ? row.own : {};
    // The row's record, not the node's: what is kept here is for every node of the session.
    kept[purpose] ??= nodeOwnBucket(row?.session ?? node.session, nested, row?.sources ?? this.host.statusSources(node.session.id), purpose === "quietness");
    return kept[purpose];
  }

  /** `HostStore.settledActivities`. */
  settled(sessions?: readonly SessionInfo[]): (ActivityState | null)[] {
    if (sessions) return settleActivities(sessions.map((session) => this.activity(session)));
    this.everySession ??= this.settled(this.catalog.sessions.filter((session) => !session.time.archived));
    return this.everySession;
  }

  /** `HostStore.subtreeWorking`. */
  subtreeWorking(sessionID: string): boolean {
    const session = this.rows.get(sessionID)?.session;
    if (!session) return false;
    const members = withDescendants(this.catalog.sessions, [session], this.catalog.children);
    return subtreesWorking(members.map((member) => this.activity(member)))[0]!;
  }

  private activity(session: SessionInfo): SettlingActivity {
    return this.rows.get(session.id)?.activity ?? { id: session.id, activity: null, working: false };
  }
}

function settlingActivity(session: SessionInfo, nested: boolean, sources: StatusSources): SettlingActivity {
  const { status, permissions, forms, questionAudience, usageLimit } = sources;
  return {
    id: session.id,
    ...(session.parentID ? { parentID: session.parentID } : {}),
    working: status?.type === "busy" || status?.type === "retry" || sources.jobs === true,
    activity: sessionActivity({ session, nested, status, permissions, forms, questionAudience, usageLimit }),
  };
}

export class HostStatuses {
  private readonly project: ReturnType<typeof createSessionTreeProjection>;
  private catalog: Catalog = { sessions: [], ids: new Set(), children: new Map() };
  private held: { snapshot: StatusSnapshot; catalog: Catalog; inputs: ReturnType<HostStore["statusInputs"]> } | null = null;

  constructor(private readonly host: HostStore) {
    this.project = createSessionTreeProjection(host.id);
  }

  /** The host's visible sessions as a tree (tracked). A node stays the same object while its session and subtree do. */
  tree(): SessionNode[] {
    return this.project(this.host.sessions());
  }

  /** `HostStore.descendants`. */
  descendants(roots: readonly SessionInfo[]): SessionInfo[] {
    const { sessions, children } = this.index();
    return withDescendants(sessions, roots, children);
  }

  private index(): Catalog {
    const sessions = this.host.sessions();
    if (sessions === this.catalog.sessions) return this.catalog;
    const children = new Map<string, SessionInfo[]>();
    for (const session of sessions) {
      if (!session.parentID || session.time.archived) continue;
      const list = children.get(session.parentID);
      if (list) list.push(session);
      else children.set(session.parentID, [session]);
    }
    return (this.catalog = { sessions, ids: new Set(sessions.map((session) => session.id)), children });
  }

  /** The statuses now (tracked): the same object until one may have changed. Take it once to read many sessions. */
  current(): StatusSnapshot {
    const { host, held } = this;
    const catalog = this.index();
    const inputs = host.statusInputs();
    const sameShared = sameElements(held?.inputs.shared, inputs.shared);
    if (held && sameShared && held.catalog === catalog && sameElements(held.inputs.live, inputs.live)) return held.snapshot;
    const rows = new Map<string, StatusRow>();
    for (const session of catalog.sessions) {
      const { id } = session;
      const nested = Boolean(session.parentID && catalog.ids.has(session.parentID));
      const running = inputs.active.has(id);
      let row = sameShared ? held?.snapshot.rows.get(id) : undefined;
      if (!row?.steady || running || row.session !== session || row.nested !== nested) {
        const sources = host.statusSources(id);
        const steady = !running && !sources.jobs && sources.usageLimit !== undefined;
        row = { session, nested, sources, activity: settlingActivity(session, nested, sources), own: {}, steady };
      }
      rows.set(id, row);
    }
    this.held = { snapshot: new StatusSnapshot(host, catalog, rows), catalog, inputs };
    return this.held.snapshot;
  }
}