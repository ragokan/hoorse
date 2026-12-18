import { expect, test } from "nsh/test";
import { isRestorableRoute, lastRouteForm, resolveStartupRoute } from "./router";
import { normalizeSettingsRoute, parseBoardDeepLink, parseRoute, parseSessionDeepLink, routeKey, routePath, routeShowsAppChrome, sameRoute } from "./routes";

test("the new route takes a folder and a draft, as buildNewSessionRoute", () => {
  expect(routePath({ kind: "new", hostId: "local" })).toBe("/h/local/new");
  expect(routePath({ kind: "new", hostId: "local", folder: "/Users/me/code/app" })).toBe(
    "/h/local/new?folder=%2FUsers%2Fme%2Fcode%2Fapp",
  );
  expect(routePath({ kind: "new", hostId: "local", folder: "/a", draftId: "d1", draftHostId: "buildbox" })).toBe(
    "/h/local/new?folder=%2Fa&draftId=d1&draftServerId=buildbox",
  );
  expect(parseRoute({ kind: "new", hostId: "local", folder: "/a", draftId: "d1" })).toEqual({
    kind: "new",
    hostId: "local",
    folder: "/a",
    draftId: "d1",
  });
  expect(parseRoute({ kind: "new", hostId: "local", folder: "" })).toEqual({ kind: "new", hostId: "local" });
  // Another folder is another form.
  expect(sameRoute({ kind: "new", hostId: "local" }, { kind: "new", hostId: "local", folder: "/a" })).toBe(false);
  expect(routeKey({ kind: "new", hostId: "local" })).toBe("new:local");
});
test("route params: archived opens, automations filters, the Projects list, the MCP page's folder", () => {
  // Without the new params, keys and paths are as before.
  expect(routeKey({ kind: "session", hostId: "local", sessionId: "s1" })).toBe("session:local:s1");
  expect(routeKey({ kind: "host-automations", hostId: "local" })).toBe("host-automations:local");
  expect(routeKey({ kind: "automations" })).toBe("automations");
  expect(routeKey({ kind: "settings", page: "projects", hostId: "local" })).toBe("settings:projects:local");
  expect(routePath({ kind: "host-automations", hostId: "local" })).toBe("/h/local/automations");
  expect(routePath({ kind: "settings", page: "mcp", hostId: "local" })).toBe("/settings/hosts/local?section=mcp");

  const archived = { kind: "session", hostId: "local", sessionId: "s1", archived: true } as const;
  expect(routePath(archived)).toBe("/h/local/s/s1?archived=1");
  expect(sameRoute(archived, { kind: "session", hostId: "local", sessionId: "s1" })).toBe(false);
  expect(parseRoute(archived)).toEqual(archived);
  expect(parseRoute({ ...archived, archived: "1" })).toEqual({ kind: "session", hostId: "local", sessionId: "s1" });

  const filtered = { kind: "host-automations", hostId: "local", status: "ended", sessionId: "ses 1" } as const;
  expect(routePath(filtered)).toBe("/h/local/automations?status=ended&sessionID=ses%201");
  expect(parseRoute(filtered)).toEqual(filtered);
  expect(parseRoute({ kind: "host-automations", hostId: "local", status: "paused", sessionId: "" })).toEqual({
    kind: "host-automations",
    hostId: "local",
  });
  expect(sameRoute(filtered, { kind: "host-automations", hostId: "local", status: "ended" })).toBe(false);
  expect(routePath({ kind: "automations", status: "ended" })).toBe("/automations?status=ended");
  expect(parseRoute({ kind: "automations", status: "ended" })).toEqual({ kind: "automations", status: "ended" });
  expect(parseRoute({ kind: "automations", status: "x" })).toEqual({ kind: "automations" });

  // Projects is one list per host: there is no per-project address, so a projectId is dropped.
  const projects = { kind: "settings", page: "projects", hostId: "local" } as const;
  expect(routePath(projects)).toBe("/settings/hosts/local?section=projects");
  expect(parseRoute(projects)).toEqual(projects);
  expect(parseRoute({ ...projects, projectId: "prj_1" })).toEqual(projects);
  const mcp = { kind: "settings", page: "mcp", hostId: "local", directory: "/Users/me/app" } as const;
  expect(routePath(mcp)).toBe("/settings/hosts/local?section=mcp&directory=%2FUsers%2Fme%2Fapp");
  expect(parseRoute(mcp)).toEqual(mcp);
  // A host's params need the host.
  expect(parseRoute({ kind: "settings", page: "projects", projectId: "prj_1" })).toEqual({ kind: "settings", page: "projects" });
});

test("the Board route: params round-trip, invalid ones dropped, remembered without its item", () => {
  expect(routePath({ kind: "board" })).toBe("/board");
  expect(routeKey({ kind: "board" })).toBe("board:::");
  const project = { kind: "board", view: "project", project: "rendair-ai/projects/1" } as const;
  expect(routePath(project)).toBe("/board?view=project&project=rendair-ai%2Fprojects%2F1");
  expect(parseRoute(project)).toEqual(project);
  const item = { kind: "board", item: "owner/repo#691" } as const;
  expect(routePath(item)).toBe("/board?item=owner%2Frepo%23691");
  expect(routeKey(item)).toBe("board:::owner/repo#691");
  expect(parseRoute(item)).toEqual(item);
  expect(sameRoute(item, { kind: "board" })).toBe(false);
  // An invalid view, project or item is dropped; the Board still opens.
  expect(parseRoute({ kind: "board", view: "table", project: "rendair-ai", item: "owner/repo#12345678" })).toEqual({ kind: "board" });
  expect(parseRoute({ kind: "board", item: "owner/repo/691" })).toEqual({ kind: "board" });
  expect(parseRoute({ kind: "board", item: "rendair-ai/rendair-next-v1#702" })).toEqual({ kind: "board", item: "rendair-ai/rendair-next-v1#702" });
  // Restorable, and saved without the item (a launch never opens on an item's sheet).
  expect(isRestorableRoute({ kind: "board" })).toBe(true);
  expect(lastRouteForm({ kind: "board", view: "mine", item: "owner/repo#691" })).toEqual({ kind: "board", view: "mine" });
  expect(lastRouteForm({ kind: "session", hostId: "local", sessionId: "s1", archived: true })).toEqual({ kind: "session", hostId: "local", sessionId: "s1" });
  expect(routeShowsAppChrome({ kind: "board" }, () => false)).toBe(true);
  // v2's views; a view this app doesn't know (a newer app's) is dropped, not the route.
  for (const view of ["sessions", "pulls"] as const) {
    expect(routePath({ kind: "board", view })).toBe(`/board?view=${view}`);
    expect(parseRoute({ kind: "board", view })).toEqual({ kind: "board", view });
  }
  expect(parseRoute({ kind: "board", view: "calendar" })).toEqual({ kind: "board" });
});

test("Board deep links: hoorse://board opens the Board's route, bad params dropped, other links refused", () => {
  const item = "northwind/aurora#702";
  expect(parseBoardDeepLink("hoorse://board?item=northwind%2Faurora%23702")).toEqual({ kind: "board", item });
  expect(parseBoardDeepLink("hoorse-beta://board?view=pulls")).toEqual({ kind: "board", view: "pulls" });
  expect(parseBoardDeepLink("hoorse://board")).toEqual({ kind: "board" });
  expect(parseBoardDeepLink("hoorse://board/?view=mine")).toEqual({ kind: "board", view: "mine" });
  // A bad item, view or project is dropped, not the link: the Board still opens.
  expect(parseBoardDeepLink("hoorse://board?item=northwind%2Faurora&view=calendar&project=harbor")).toEqual({ kind: "board" });
  // An unencoded "#" ends the query: the item is cut short and dropped.
  expect(parseBoardDeepLink("hoorse://board?item=northwind/aurora#702")).toEqual({ kind: "board" });
  // Round trip: the route's own path after hoorse://board.
  const routes = [
    { kind: "board" },
    { kind: "board", item },
    { kind: "board", view: "sessions" },
    { kind: "board", view: "project", project: "harbor/projects/3", item: "harbor/api#9" },
  ] as const;
  for (const route of routes) expect(parseBoardDeepLink(`hoorse://board${routePath(route).slice("/board".length)}`)).toEqual(route);
  // Not a Board link: another scheme, another host, a path, credentials or a port, or no URL at all.
  for (const link of [
    "https://board?item=northwind%2Faurora%23702",
    "trustme://board?item=northwind%2Faurora%23702",
    "hoorse://h/srv/s/ses_1",
    "hoorse://boards?view=mine",
    "hoorse://board/item?item=northwind%2Faurora%23702",
    "hoorse://user:pw@board",
    "hoorse://board:8080",
    "board?item=northwind%2Faurora%23702",
  ])
    expect(parseBoardDeepLink(link)).toBeNull();
  // Each parser takes only its own links.
  expect(parseSessionDeepLink("hoorse://board?item=northwind%2Faurora%23702")).toBeNull();
  expect(parseBoardDeepLink("hoorse://h/srv/s/ses_1")).toBeNull();
});

test("an archived open is not where the app reopens", () => {
  const live = { kind: "session", hostId: "local", sessionId: "s1" } as const;
  expect(isRestorableRoute(live)).toBe(true);
  expect(isRestorableRoute({ ...live, archived: true })).toBe(false);
  expect(isRestorableRoute({ kind: "host-automations", hostId: "local", status: "ended" })).toBe(true);
  expect(resolveStartupRoute({ lastRoute: { ...live, archived: true }, hostIds: ["local"] })).toEqual({ kind: "new", hostId: "local" });
});
test("old Settings pages open where their sections moved (MERGED_SETTINGS_SECTION_SLUGS)", () => {
  expect(normalizeSettingsRoute({ kind: "settings", page: "sidebar" })).toEqual({ kind: "settings", page: "appearance" });
  // General is gone: its address, and the Chat and Terminal sections, open the first device page.
  expect(normalizeSettingsRoute({ kind: "settings", page: "general" })).toEqual({ kind: "settings", page: "hosts" });
  expect(normalizeSettingsRoute({ kind: "settings", page: "terminal" })).toEqual({ kind: "settings", page: "hosts" });
  expect(normalizeSettingsRoute({ kind: "settings", page: "chat" })).toEqual({ kind: "settings", page: "hosts" });
  // About is its own page again, not General.
  expect(normalizeSettingsRoute({ kind: "settings", page: "about" })).toEqual({ kind: "settings", page: "about" });
  // Own keys only.
  expect(normalizeSettingsRoute({ kind: "settings", page: "constructor" })).toEqual({ kind: "settings", page: "constructor" });
  // A host's Connections moved to its page under This device → Saved hosts.
  expect(normalizeSettingsRoute({ kind: "settings", page: "connections", hostId: "local" })).toEqual({
    kind: "settings",
    page: "hosts",
    hostId: "local",
  });
  expect(parseRoute({ kind: "settings", page: "sidebar" })).toEqual({ kind: "settings", page: "appearance" });
  expect(normalizeSettingsRoute({ kind: "history" })).toEqual({ kind: "history" });
});

test("a host's Overview and Subscriptions pages open its merged Saved hosts page; a project's address opens the project list", () => {
  expect(normalizeSettingsRoute({ kind: "settings", page: "host", hostId: "local" })).toEqual({ kind: "settings", page: "hosts", hostId: "local" });
  expect(normalizeSettingsRoute({ kind: "settings", page: "accounts", hostId: "local" })).toEqual({ kind: "settings", page: "hosts", hostId: "local" });
  expect(normalizeSettingsRoute({ kind: "settings", page: "agents", hostId: "local" })).toEqual({ kind: "settings", page: "hosts", hostId: "local" });
  // The per-project page is gone: its address keeps the host and opens the list.
  expect(parseRoute({ kind: "settings", page: "projects", hostId: "local", projectId: "prj_1" })).toEqual({ kind: "settings", page: "projects", hostId: "local" });
});
