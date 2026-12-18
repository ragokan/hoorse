// The app's routes as typed values.
//   /                              → startup (restore the last session, else New, else Welcome)
//   /h/[serverId]/s/[sessionID]?archived=1 → session { archived? } (History's read-only open)
//   /h/[serverId]/new?folder=&draftId=&draftServerId= → new { folder?, draftId?, draftHostId? }
//   /h/[serverId]/folder?path=     → folder
//   /h/[serverId]/automations?status=&sessionID= → host-automations { status?, sessionId? }
//   /sessions                      → history
//   /automations?status=           → automations { status? }
//   /machine, /welcome, /open-project
//   /board?view=&project=&item=    → board { view?, project?, item? } (item: a canonical owner/repo#123)
//   /settings, /settings/[section] → settings { page }
//   /settings/hosts/[serverId]?section= → settings { page: <host section>, hostId }
//   /settings/hosts/[serverId]/projects → settings { page: "projects", hostId } (the Projects list; no page per project)
//   /settings/hosts/[serverId]/mcp?directory= → settings { page: "mcp", hostId, directory }
// Hosts are named by the Core's host id (`core.host(id)`), not the daemon's serverId.
import { trustme } from "#trustme";

/** The automations list's first filter (`?status=`): running and scheduled (`runnable`), or `ended`. */
export type AutomationStatus = "runnable" | "ended";

/** The Board's views. */
export type BoardView = "mine" | "project" | "sessions" | "pulls";

const BOARD_VIEWS: readonly BoardView[] = ["mine", "project", "sessions", "pulls"];

/** Whether `value` is one of the Board's views (a stored or linked view from a newer app is not). */
export function isBoardView(value: unknown): value is BoardView {
  return BOARD_VIEWS.includes(value as BoardView);
}

/** A canonical item ref, `owner/repo#123` (the Board's `item`). */
const BOARD_ITEM_REF = /^[\w.-]+\/[\w.-]+#\d{1,7}$/;

/** Whether `value` is a canonical item ref the Board's route takes (a push's `board`, a link's `item`). */
export function isBoardItemRef(value: unknown): value is string {
  return typeof value === "string" && BOARD_ITEM_REF.test(value);
}
/** A project source, `owner/projects/N`. */
const BOARD_PROJECT = /^[\w.-]+\/projects\/\d{1,7}$/;

export type Route =
  | { kind: "startup" }
  | { kind: "welcome" }
  | {
      kind: "session";
      hostId: string;
      sessionId: string;
      /**
       * History's read-only open of an archived session (`buildArchivedSessionRoute`, `?archived=1`):
       * the screen keeps it instead of leaving. Not saved as the last route (`rememberLastRoute`).
       */
      archived?: boolean;
    }
  | {
      kind: "new";
      hostId: string;
      /** The project folder the form opens on (buildNewSessionRoute's `folder`); none: the form's own choice. */
      folder?: string;
      /** A draft to resume (`draftId`): a forked transcript, a saved composer draft. */
      draftId?: string;
      /** The host the draft belongs to when it is not `hostId` (`draftServerId`, as a Core host id). */
      draftHostId?: string;
    }
  | { kind: "folder"; hostId: string; folder: string }
  | {
      kind: "host-automations";
      hostId: string;
      /** The list's first filter; none: `runnable`. */
      status?: AutomationStatus;
      /** Only the automations this session created (`?sessionID=`, "Created by this session"). */
      sessionId?: string;
    }
  | { kind: "history" }
  | { kind: "dashboard" }
  | { kind: "automations"; status?: AutomationStatus }
  | { kind: "machine" }
  | {
      kind: "board";
      /** The Board's view; none: the device's saved view (`@hoorse:board`). */
      view?: BoardView;
      /** The Project view's project, `owner/projects/N`; none: the host's saved one. */
      project?: string;
      /** An open item, canonical `owner/repo#123`: a page beside the list (wide) or a sheet over it (compact). */
      item?: string;
    }
  | { kind: "open-project" }
  | {
      kind: "settings";
      page: string;
      hostId?: string;
      /** The folder the MCP page opens on (`mcp?directory=`); with `hostId`. */
      directory?: string;
    };

export type RouteKind = Route["kind"];
export type RouteOf<K extends RouteKind> = Extract<Route, { kind: K }>;

/** The settings page `settings.toggle` opens from 600 pt up (wide `/settings` shows General). */
export const DEFAULT_SETTINGS_PAGE = "hosts";
/**
 * Bare `/settings` (`{ page: "" }`): the compact layout's root list, which pushes each page on the
 * stack; wide, Settings shows DEFAULT_SETTINGS_PAGE for it.
 */
export const SETTINGS_ROOT_PAGE = "";

/**
 * This device's sections that were merged into another page or removed: their addresses still open a
 * page. General is gone: its settings are fixed at their defaults, so its addresses open Saved hosts.
 */
const MERGED_SETTINGS_PAGES: Readonly<Record<string, string>> = {
  general: "hosts",
  chat: "hosts",
  terminal: "hosts",
  sidebar: "appearance",
};

/** A host's pages that were merged into its Saved hosts page or removed: their addresses open that page. */
const MERGED_HOST_PAGES: Readonly<Record<string, string>> = {
  connections: "hosts",
  host: "hosts",
  accounts: "hosts",
  agents: "hosts",
};

/**
 * A settings route with a merged or moved page replaced by where it went: `general`, `chat` and `terminal` open
 * Saved hosts, `sidebar` Appearance, and a host's `connections` its Saved hosts page. Other routes come back as
 * they are.
 */
export function normalizeSettingsRoute<R extends Route>(route: R): R | RouteOf<"settings"> {
  if (route.kind !== "settings") return route;
  if (route.hostId) {
    const moved = Object.hasOwn(MERGED_HOST_PAGES, route.page) ? MERGED_HOST_PAGES[route.page] : undefined;
    return moved ? { kind: "settings", page: moved, hostId: route.hostId } : route;
  }
  const merged = Object.hasOwn(MERGED_SETTINGS_PAGES, route.page) ? MERGED_SETTINGS_PAGES[route.page] : undefined;
  return merged ? { kind: "settings", page: merged } : route;
}

/** The route's host, for routes under `/h/[serverId]` and host settings pages. */
export function routeHostId(route: Route): string | null {
  return "hostId" in route && route.hostId ? route.hostId : null;
}

export function isSettingsRoute(route: Route): route is RouteOf<"settings"> {
  return route.kind === "settings";
}

/** Session and folder routes: the ones focus mode strips down to the chat. */
export function isFocusModeRoute(route: Route): boolean {
  return route.kind === "session" || route.kind === "folder";
}

/** Routes outside a host that still show the app chrome. */
const HOSTLESS_CHROME_ROUTES: ReadonlySet<RouteKind> = new Set([
  "history",
  "dashboard",
  "automations",
  "machine",
  "board",
  "open-project",
]);

/** `showAppChrome && !settings`: the sidebar belongs on this route (before the user's toggles). */
export function routeShowsAppChrome(route: Route, hostExists: (hostId: string) => boolean): boolean {
  if (route.kind === "settings") return false;
  if (HOSTLESS_CHROME_ROUTES.has(route.kind)) return true;
  if (route.kind === "welcome" || route.kind === "startup") return false;
  const hostId = routeHostId(route);
  return hostId !== null && hostExists(hostId);
}

export function sameRoute(a: Route, b: Route): boolean {
  return routeKey(a) === routeKey(b);
}

/** A stable string for a route (map keys, comparisons). */
export function routeKey(route: Route): string {
  switch (route.kind) {
    case "session":
      return `session:${route.hostId}:${route.sessionId}${route.archived ? ":archived" : ""}`;
    case "new":
      // new-session's draftKey: another folder or draft is another form.
      return route.folder || route.draftId || route.draftHostId
        ? `new:${route.hostId}:${route.folder ?? ""}:${route.draftId ?? ""}:${route.draftHostId ?? ""}`
        : `new:${route.hostId}`;
    case "host-automations":
      return route.status || route.sessionId
        ? `${route.kind}:${route.hostId}:${route.status ?? ""}:${route.sessionId ?? ""}`
        : `${route.kind}:${route.hostId}`;
    case "automations":
      return route.status ? `automations:${route.status}` : "automations";
    case "folder":
      return `folder:${route.hostId}:${route.folder}`;
    case "board":
      return `board:${route.view ?? ""}:${route.project ?? ""}:${route.item ?? ""}`;
    case "settings":
      return route.directory
        ? `settings:${route.page}:${route.hostId ?? ""}:${route.directory}`
        : `settings:${route.page}:${route.hostId ?? ""}`;
    default:
      return route.kind;
  }
}

/** The route as a path, for logs and deep links. */
export function routePath(route: Route): string {
  const e = encodeURIComponent;
  switch (route.kind) {
    case "startup":
      return "/";
    case "session":
      return `/h/${e(route.hostId)}/s/${e(route.sessionId)}${route.archived ? "?archived=1" : ""}`;
    case "new": {
      // buildNewSessionRoute: `?folder=` (even empty) when a folder or a draft is given.
      if (!route.folder && !route.draftId && !route.draftHostId) return `/h/${e(route.hostId)}/new`;
      const draft = route.draftId ? `&draftId=${e(route.draftId)}` : "";
      const owner = route.draftHostId && route.draftHostId !== route.hostId ? `&draftServerId=${e(route.draftHostId)}` : "";
      return `/h/${e(route.hostId)}/new?folder=${e(route.folder ?? "")}${draft}${owner}`;
    }
    case "folder":
      return `/h/${e(route.hostId)}/folder?path=${e(route.folder)}`;
    case "host-automations":
      return `/h/${e(route.hostId)}/automations${query({ status: route.status, sessionID: route.sessionId })}`;
    case "automations":
      return `/automations${query({ status: route.status })}`;
    case "history":
      return "/sessions";
    case "board":
      return `/board${query({ view: route.view, project: route.project, item: route.item })}`;
    case "settings":
      return route.hostId
        ? `/settings/hosts/${e(route.hostId)}?section=${e(route.page)}${query({ directory: route.directory }, "&")}`
        : route.page === SETTINGS_ROOT_PAGE
          ? "/settings"
          : `/settings/${e(route.page)}`;
    default:
      return `/${route.kind}`;
  }
}

/** `?a=1&b=2` of the params that are set (`&a=1…` after another query). */
function query(params: Record<string, string | undefined>, lead: "?" | "&" = "?"): string {
  const parts = Object.entries(params)
    .filter((entry): entry is [string, string] => !!entry[1])
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`);
  return parts.length ? lead + parts.join("&") : "";
}

function automationStatus(value: unknown): AutomationStatus | null {
  return value === "runnable" || value === "ended" ? value : null;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Validates a stored or received route; `null` for anything malformed. */
export function parseRoute(value: unknown): Route | null {
  if (value === null || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  switch (r.kind) {
    case "session": {
      if (!nonEmpty(r.hostId) || !nonEmpty(r.sessionId)) return null;
      const route: RouteOf<"session"> = { kind: "session", hostId: r.hostId, sessionId: r.sessionId };
      if (r.archived === true) route.archived = true;
      return route;
    }
    case "new": {
      if (!nonEmpty(r.hostId)) return null;
      const route: RouteOf<"new"> = { kind: "new", hostId: r.hostId };
      if (nonEmpty(r.folder)) route.folder = r.folder;
      if (nonEmpty(r.draftId)) route.draftId = r.draftId;
      if (nonEmpty(r.draftHostId)) route.draftHostId = r.draftHostId;
      return route;
    }
    case "host-automations": {
      if (!nonEmpty(r.hostId)) return null;
      const route: RouteOf<"host-automations"> = { kind: "host-automations", hostId: r.hostId };
      const status = automationStatus(r.status);
      if (status) route.status = status;
      if (nonEmpty(r.sessionId)) route.sessionId = r.sessionId;
      return route;
    }
    case "automations": {
      const status = automationStatus(r.status);
      return status ? { kind: "automations", status } : { kind: "automations" };
    }
    case "folder":
      return nonEmpty(r.hostId) && nonEmpty(r.folder) ? { kind: "folder", hostId: r.hostId, folder: r.folder } : null;
    case "board": {
      // Invalid params are dropped, not the route: a bad link still opens the Board.
      const route: RouteOf<"board"> = { kind: "board" };
      if (isBoardView(r.view)) route.view = r.view;
      if (typeof r.project === "string" && BOARD_PROJECT.test(r.project)) route.project = r.project;
      if (isBoardItemRef(r.item)) route.item = r.item;
      return route;
    }
    case "settings": {
      if (r.page === SETTINGS_ROOT_PAGE && !nonEmpty(r.hostId)) return { kind: "settings", page: SETTINGS_ROOT_PAGE };
      if (!nonEmpty(r.page)) return null;
      if (!nonEmpty(r.hostId)) return normalizeSettingsRoute({ kind: "settings", page: r.page });
      const route: RouteOf<"settings"> = { kind: "settings", page: r.page, hostId: r.hostId };
      if (nonEmpty(r.directory)) route.directory = r.directory;
      return normalizeSettingsRoute(route);
    }
    case "startup":
    case "welcome":
    case "history":
    case "dashboard":
    case "machine":
    case "open-project":
      return { kind: r.kind };
    default:
      return null;
  }
}

/**
 * A `hoorse://h/<serverId>/s/<sessionID>` link. Hoorse Beta
 * claims `hoorse-beta` instead of `hoorse`, so its links (and a pasted `hoorse://` one) open here too; Trustme its own.
 */
const SESSION_LINK_PROTOCOLS = new Set(["hoorse:", "hoorse-beta:", ...(trustme ? [`${trustme.scheme}:`] : [])]);

export interface SessionDeepLinkTarget {
  serverId: string;
  sessionID: string;
}

export function parseSessionDeepLink(input: string): SessionDeepLinkTarget | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (
    !SESSION_LINK_PROTOCOLS.has(url.protocol) ||
    url.hostname !== "h" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 3 || segments[1] !== "s") return null;
  try {
    const serverId = decodeURIComponent(segments[0] ?? "").trim();
    const sessionID = decodeURIComponent(segments[2] ?? "").trim();
    return serverId && sessionID ? { serverId, sessionID } : null;
  } catch {
    return null;
  }
}
/** Board links: Hoorse's and the beta's schemes. Trustme has no Board, so it takes none. */
const BOARD_LINK_PROTOCOLS = new Set(trustme ? [] : ["hoorse:", "hoorse-beta:"]);

/**
 * A `hoorse://board?view=&project=&item=` link as the Board's route, with the route's own params
 * (`routePath`): `hoorse://board?item=owner%2Frepo%23702` opens that item. A bad param is dropped and
 * the Board still opens; anything after `#` is ignored. Null for a link that isn't a Board link.
 */
export function parseBoardDeepLink(input: string): RouteOf<"board"> | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (
    !BOARD_LINK_PROTOCOLS.has(url.protocol) ||
    url.hostname !== "board" ||
    url.username ||
    url.password ||
    url.port ||
    (url.pathname !== "" && url.pathname !== "/")
  ) {
    return null;
  }
  const params = url.searchParams;
  const route = parseRoute({ kind: "board", view: params.get("view"), project: params.get("project"), item: params.get("item") });
  return route?.kind === "board" ? route : null;
}
