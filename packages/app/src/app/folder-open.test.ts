// Launching the app with a folder (`open -a Hoorse /path`, cold or while it runs) reaches the
// shell as Application's openFiles (nsh.json declares the folder type): the path waits until
// the saved hosts have loaded and the startup route has settled, non-folders are ignored, then
// the registered folder handler (the add-project feature's host chooser) or, without one, the
// local (else only) host's new-session route takes it, in the one window, launch folder or
// later one alike. The first folder of an openFiles batch wins.
//   nsh test -j 1 src/app/folder-open.test.ts
import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { configureFolderOpen, configureHosts, type ShellHosts } from "./index";
import type { Route } from "./navigation/routes";
import { resetNavigation, route } from "./navigation/router";
import { flushPendingOpenFolder, openFolderPath, openFolderPaths } from "./root";

interface FakeHosts {
  hosts: ShellHosts;
  setLoaded(loaded: boolean): void;
}

function fakeHosts(ids: readonly string[], localId: string | null): FakeHosts {
  const loaded = signal(false);
  const hosts: ShellHosts = {
    hostIds: () => ids,
    registryLoaded: () => loaded(),
    ready: () => Promise.resolve(),
    anyHostOnline: () => false,
    firstOnlineHostId: () => null,
    hostIdForServerId: () => null,
    sessionFolder: () => null,
    isLocalHost: (hostId) => hostId === localId,
  };
  return { hosts, setLoaded: (v) => loaded.set(v) };
}

function setup(ids: readonly string[] = ["host-a"], localId: string | null = null): FakeHosts {
  const fake = fakeHosts(ids, localId);
  configureHosts(fake.hosts);
  resetNavigation();
  return fake;
}

/** A launch folder arrives during startup (cold), then the app settles: hosts load, route resolves. */
async function settleCold(fake: FakeHosts): Promise<void> {
  fake.setLoaded(true);
  resetNavigation({ kind: "welcome" });
  flushPendingOpenFolder();
}

test("a cold folder is handed to the registered handler for the main window once settled", async () => {
  const fake = setup();
  const opened: { path: string; navigateTo: (route: Route) => void }[] = [];
  configureFolderOpen({
    openFolder: (path, navigateTo) => opened.push({ path, navigateTo }),
    isDirectory: async () => true,
  });
  try {
    expect(await openFolderPath("/repo")).toBe(true);
    expect(opened).toEqual([]);
    await settleCold(fake);
    expect(opened.length).toBe(1);
    expect(opened[0]!.path).toBe("/repo");
    opened[0]!.navigateTo({ kind: "new", hostId: "host-a", folder: "/repo" });
    expect(route()).toEqual({ kind: "new", hostId: "host-a", folder: "/repo" });
  } finally {
    configureFolderOpen(null);
  }
});

test("a folder arriving after the app settled goes to the main window through the handler, navigated at choice time", async () => {
  const fake = setup();
  fake.setLoaded(true);
  resetNavigation({ kind: "welcome" });
  const opened: { path: string; navigateTo: (route: Route) => void }[] = [];
  configureFolderOpen({
    openFolder: (path, navigateTo) => opened.push({ path, navigateTo }),
    isDirectory: async () => true,
  });
  try {
    expect(await openFolderPath("/repo")).toBe(true);
    // Nothing moves until the handler navigates (choosing a host opens its session in the main window).
    expect(opened.length).toBe(1);
    expect(opened[0]!.path).toBe("/repo");
    expect(route()).toEqual({ kind: "welcome" });
    opened[0]!.navigateTo({ kind: "new", hostId: "host-a", folder: "/repo" });
    expect(route()).toEqual({ kind: "new", hostId: "host-a", folder: "/repo" });
  } finally {
    configureFolderOpen(null);
  }
});

test("the first folder of a batch wins; a file path is not a project folder and keeps its name", async () => {
  const fake = setup();
  fake.setLoaded(true);
  resetNavigation({ kind: "welcome" });
  const checked: string[] = [];
  const opened: string[] = [];
  configureFolderOpen({
    openFolder: (path) => opened.push(path),
    isDirectory: async (path) => {
      checked.push(path);
      return path !== "/repo/a.ts";
    },
  });
  try {
    expect(await openFolderPaths(["/repo/a.ts", "/repo ", "/other"])).toBe(true);
    expect(checked).toEqual(["/repo/a.ts", "/repo "]);
    expect(opened).toEqual(["/repo "]);
  } finally {
    configureFolderOpen(null);
  }
});

test("without a handler, a cold folder opens a new session on the only host in the main window", async () => {
  const fake = setup(["host-a"]);
  configureFolderOpen({ openFolder: null, isDirectory: async () => true });
  try {
    expect(await openFolderPath("/repo")).toBe(true);
    await settleCold(fake);
    expect(route()).toEqual({ kind: "new", hostId: "host-a", folder: "/repo" });
  } finally {
    configureFolderOpen(null);
  }
});

test("without a handler, the local host takes a cold folder over a remote one", async () => {
  const fake = setup(["host-a", "host-b"], "host-b");
  configureFolderOpen({ openFolder: null, isDirectory: async () => true });
  try {
    expect(await openFolderPath("/repo")).toBe(true);
    await settleCold(fake);
    expect(route()).toEqual({ kind: "new", hostId: "host-b", folder: "/repo" });
  } finally {
    configureFolderOpen(null);
  }
});

test("without a handler, a warm folder opens its new session in the main window", async () => {
  const fake = setup(["host-a"]);
  fake.setLoaded(true);
  resetNavigation({ kind: "welcome" });
  configureFolderOpen({ openFolder: null, isDirectory: async () => true });
  try {
    expect(await openFolderPath("/repo")).toBe(true);
    expect(route()).toEqual({ kind: "new", hostId: "host-a", folder: "/repo" });
  } finally {
    configureFolderOpen(null);
  }
});
