// History's data: the archived sessions of the host scope, filtered, searched and newest first, with
// what is still loading and what failed. History never lists an unarchived session.
import { computed, effect, signal, untracked } from "nsh";
import {
  folderName,
  type CatalogProject,
  type Core,
  type HostStore,
  type SessionNode,
} from "../../core";
import { scoreTextFields } from "@hoorse/protocol/search/text-match";
import { whileAppDataActive } from "../../app";
import { ALL_HOSTS } from "../../ui";
import { archivedFailures, archivedLoadState, archivedSessionTree, ensureArchived } from "./archived";
import { branchReaderFor } from "../sidebar/branch-reader";
import {
  historyFolderOptions,
  historyFiltersReady,
  matchesHistoryFilters,
  type HistoryFilters,
} from "./logic/filters";

/** The host filter's "every host" value (src/ui's, ALL_HOSTS_OPTION_ID). */
export { ALL_HOSTS };
const CLOCK_MS = 5 * 60_000;

export interface HistoryHostError {
  serverId: string;
  serverName: string;
  message: string;
  retry: boolean;
}

export interface HistorySessionMetadata {
  projectDirectory: string;
  /** The project's name, else the folder's last path part. */
  folder: string;
  project: CatalogProject | undefined;
}

function sameOrInside(directory: string, root: string) {
  return directory === root || directory.startsWith(`${root.replace(/\/+$/, "")}/`);
}

/** The session's project (by id, else the worktree that holds its folder) and what the row names. */
export function historySessionMetadata(node: SessionNode, projects: readonly CatalogProject[] | undefined): HistorySessionMetadata {
  const directory = node.session.location.directory;
  const projectID = node.session.projectID;
  const project =
    projects?.find((entry) => entry.id === projectID || entry.previousProjectIDs?.includes(projectID ?? "")) ??
    projects?.find((entry) => [entry.canonical, ...entry.sandboxes].some((root) => sameOrInside(directory, root)));
  return {
    projectDirectory: project?.canonical || directory,
    folder: project?.name || folderName(directory) || directory,
    project,
  };
}

/** Whether a host is still reading its first catalog (`connecting` / `loading`). */
function hostLoading(host: HostStore): boolean {
  const status = host.link.status();
  if (status === "idle" || status === "connecting") return true;
  return status === "online" && host.phase() === "syncing";
}

export function createHistoryModel(input: { core: Core; hostId: () => string; search: () => string; filters: () => HistoryFilters }) {
  const { core } = input;
  // One clock for the age filter, renewed every few minutes and on refresh.
  const now = signal(Date.now());
  whileAppDataActive(() => {
    now.set(Date.now());
    const timer = setInterval(() => now.set(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  });
  const refreshing = signal(false);

  // History lists the archive, which a host sends only to a view that asks for it.
  effect(() => {
    const online = core.hosts().filter((host) => host.connected());
    untracked(() => {
      for (const host of online) void ensureArchived(host);
    });
  });

  const allHosts = () => core.hosts();
  const scopeHosts = computed(() => allHosts().filter((host) => input.hostId() === ALL_HOSTS || host.id === input.hostId()));
  const pendingArchive = (host: HostStore) =>
    host.connected() && host.archivedSessions() === undefined && archivedLoadState(host.id).error === null;
  const archivedLoading = () => scopeHosts().some(pendingArchive);
  const archivedFailed = () => archivedFailures(scopeHosts()).length > 0;

  // The archived sessions of every host as a tree: an archived child whose parent is still active is a root here.
  const archived = computed(() => archivedSessionTree(allHosts()));
  const roots = computed(() => new Set(archived()));
  const candidates = computed(() => {
    const flat: SessionNode[] = [];
    const visit = (node: SessionNode) => {
      flat.push(node);
      node.children.forEach(visit);
    };
    archived().forEach(visit);
    const scope = input.hostId();
    return flat.filter((node) => scope === ALL_HOSTS || node.serverId === scope);
  });
  /**
   * The session ids each host holds: its active catalog and its archive. A session whose parent is one of them is
   * a subagent, whichever list it is in, so an archived child of an active parent waits for the Subagents filter.
   */
  const known = computed(() => {
    const byHost = new Map<string, Set<string>>();
    const add = (serverId: string, id: string) => {
      const ids = byHost.get(serverId) ?? new Set<string>();
      ids.add(id);
      byHost.set(serverId, ids);
    };
    for (const host of allHosts()) for (const session of host.sessions()) add(host.id, session.id);
    const visit = (node: SessionNode) => {
      add(node.serverId, node.session.id);
      node.children.forEach(visit);
    };
    archived().forEach(visit);
    return byHost;
  });

  const metadata = (node: SessionNode) => historySessionMetadata(node, core.host(node.serverId)?.projects());
  const branches = branchReaderFor(core);
  const branchOf = (node: SessionNode, enabled: boolean) => {
    if (!enabled) return "";
    return branches.branch(node.serverId, node.session.location.directory, node.session.projectID);
  };

  const pendingCatalogs = computed(() => new Set(allHosts().filter(hostLoading).map((host) => host.id)));

  const nodes = computed(() => {
    const query = input.search().trim();
    const filters = input.filters();
    const clock = now();
    const rootSet = roots();
    const knownIds = known();
    const catalogsLoading = pendingCatalogs();
    return candidates()
      .filter((node) => {
        // An archived child can be read before its active parent: its row waits for that host's catalog.
        if (catalogsLoading.has(node.serverId)) return false;
        const parentID = node.session.parentID;
        const root = rootSet.has(node) && !(parentID && knownIds.get(node.serverId)?.has(parentID));
        if (!matchesHistoryFilters(node, filters, { searching: Boolean(query), now: clock, root }))
          return false;
        if (!query) return true;
        const fields = metadata(node);
        return (
          scoreTextFields(
            query,
            [node.session.title ?? "", node.session.agent ?? "", node.session.location.directory, fields.folder, branchOf(node, true)],
            { typoTolerant: true },
          ) !== null
        );
      })
      .sort((a, b) => b.session.time.updated - a.session.time.updated);
  });

  const folders = computed(() =>
    historyFolderOptions(candidates(), (id) => core.host(id)?.name() ?? id, scopeHosts().length > 1),
  );
  const loadingHosts = () => scopeHosts().filter(hostLoading).length;
  // Every host that is not ready, loading or connecting errors here —
  // the shared availability wording where one exists (unavailable/version/refused), else
  // "Could not load history" — with Retry only where a retry helps (availabilityRetry).
  const errors = computed<HistoryHostError[]>(() => {
    const list: HistoryHostError[] = scopeHosts().flatMap((host) => {
      const availability = host.availability();
      if (availability === "ready" || availability === "loading" || availability === "connecting") return [];
      const message =
        availability === "error" || availability === "disconnected"
          ? "Could not load history"
          : (host.availabilityMessage() ?? "Could not load history");
      return [{ serverId: host.id, serverName: host.name(), message, retry: host.availabilityRetry() !== null }];
    });
    // A failed archive read leaves only the archived sessions already known.
    if (archivedFailed())
      list.push({ serverId: "archive", serverName: "Archived sessions", message: "Could not be loaded. Only the ones already known are listed", retry: true });
    return list;
  });

  return {
    nodes: () => (historyFiltersReady() ? nodes() : []),
    /** Every archived session in scope before any filter, for "N of M". */
    total: () => candidates().length,
    folders: () => folders(),
    loadingHosts,
    loadingArchive: archivedLoading,
    concealed: () => nodes().length === 0 && candidates().length > 0,
    errors: () => errors(),
    isLoading: () => !historyFiltersReady() || (nodes().length === 0 && (archivedLoading() || loadingHosts() > 0)),
    isRefreshing: () => refreshing(),
    metadata,
    branchOf,
    retry() {
      // retrySessionRead per host: re-send a refused subscription, or re-read the sessions.
      for (const host of scopeHosts()) void host.retryAvailability().catch(() => {});
      for (const host of archivedFailures(scopeHosts())) void ensureArchived(host, true);
    },
    async refresh() {
      refreshing.set(true);
      await Promise.allSettled(scopeHosts().map((host) => host.sync()));
      now.set(Date.now());
      refreshing.set(false);
    },
  };
}

export type HistoryModel = ReturnType<typeof createHistoryModel>;