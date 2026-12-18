// The Board Sources sheet over the fake Board source: default no setup, save suggestion, add/change/clear
// project, URL normalization and bad input, save rev and stale_rev, reader host switch and persistence,
// outdated host. Pure helpers (normalization, reader host default, counts) are tested here too.
//   nsh test src/features/board/dev/sources.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { chooseReaderHostId } from "../sources/host";
import { mineCounts, mineHint, normalizeProjectInput, projectStatusCount, SourcesModel } from "../sources/model";

const ENTRY = "../sources/dev/Entry.tsx";
const CONFIG_KEY = "@hoorse:dev/board-sources";
const CALLS_KEY = "@hoorse:dev/board-sources-calls";
const PREFS_KEY = "@hoorse:board";

interface Call {
  host: string;
  method: string;
  input: any;
}

function calls(app: App): Call[] {
  return JSON.parse(app.storage()[CALLS_KEY] ?? "[]") as Call[];
}

function prefs(app: App): any {
  const raw = app.storage()[PREFS_KEY];
  return raw ? JSON.parse(raw) : null;
}

async function start(
  config: object,
  options: { width?: number; height?: number; storage?: Record<string, string> } = {},
): Promise<App> {
  const app = await open(ENTRY, {
    platform: "macos",
    width: options.width ?? 1280,
    height: options.height ?? 800,
    storage: { [CONFIG_KEY]: JSON.stringify(config), ...(options.storage ?? {}) },
  });
  await app.waitFor("id:sources-sheet", { timeout: 20_000 });
  return app;
}

test("project input takes owner/projects/N and GitHub project URLs", () => {
  expect(normalizeProjectInput("northwind/projects/1")).toBe("northwind/projects/1");
  expect(normalizeProjectInput("  Northwind/projects/1  ")).toBe("northwind/projects/1");
  expect(normalizeProjectInput("https://github.com/orgs/acme/projects/7")).toBe("acme/projects/7");
  expect(normalizeProjectInput("https://github.com/users/acme/projects/7/")).toBe("acme/projects/7");
  expect(normalizeProjectInput("https://github.com/orgs/acme/projects/7/views/3?foo=1")).toBe("acme/projects/7");
  expect(normalizeProjectInput("https://github.com/orgs/acme/projects/0")).toBeNull();
  expect(normalizeProjectInput("https://github.com/orgs/acme/projects/07")).toBeNull();
  expect(normalizeProjectInput("https://example.com/orgs/acme/projects/7")).toBeNull();
  expect(normalizeProjectInput("acme/aurora")).toBeNull();
  expect(normalizeProjectInput("")).toBeNull();
});

test("reader host defaults to the local host when connected, else the first connected saved host", () => {
  const local = { id: "local", local: true, connected: true };
  const remote = { id: "remote", local: false, connected: true };
  const offlineLocal = { id: "local", local: true, connected: false };
  const offlineRemote = { id: "remote", local: false, connected: false };
  expect(chooseReaderHostId([local, remote], undefined)).toBe("local");
  expect(chooseReaderHostId([offlineLocal, remote], undefined)).toBe("remote");
  expect(chooseReaderHostId([local, remote], "remote")).toBe("remote");
  expect(chooseReaderHostId([offlineLocal, remote], "local")).toBe("remote");
  expect(chooseReaderHostId([offlineLocal, remote], "gone")).toBe("remote");
  expect(chooseReaderHostId([offlineLocal, offlineRemote], undefined)).toBeUndefined();
});

test("a host that keeps the Board fresh is read before the local host, after the device's own pick", () => {
  const local = { id: "local", local: true, connected: true };
  const fresh = { id: "fresh", local: false, connected: true, refreshing: true };
  const other = { id: "other", local: false, connected: true };
  expect(chooseReaderHostId([local, fresh], undefined)).toBe("fresh");
  expect(chooseReaderHostId([local, other, fresh], undefined)).toBe("fresh");
  expect(chooseReaderHostId([local, fresh], "local")).toBe("local");
  expect(chooseReaderHostId([local, { ...fresh, connected: false }], undefined)).toBe("local");
  expect(chooseReaderHostId([{ ...local, connected: false }, other, fresh], undefined)).toBe("fresh");
});

test("the Sources model starts with all Your items on and Save saves the suggested project", () => {
  const model = new SourcesModel();
  model.seed({
    v: 1,
    rev: 0,
    project: null,
    suggested: "northwind/projects/1",
    mine: { assigned: true, authored: true, reviews: true },
  });
  expect(model.mine()).toEqual({ assigned: true, authored: true, reviews: true });
  expect(model.effectiveProject()).toBe("northwind/projects/1");
  expect(model.isSuggested()).toBe(true);
  expect(model.canSave()).toBe(true);
  expect(projectStatusCount([{ option: "a" }, { option: null }])).toBe(1);
});

test("mine hints and counts read the last mine answer", () => {
  const response = {
    gh: "ok",
    login: "demo-dev",
    fetched: 0,
    stale: false,
    repos: 2,
    entries: [],
  } as any;
  expect(mineCounts(response)).toEqual({ assigned: 0, authored: 0, authoredRepos: 0, reviews: 0 });
  expect(mineHint("assigned", null)).toBeUndefined();
  expect(mineHint("assigned", mineCounts(response))).toBe("none right now");
});

test("with no setup Your items are on, the suggested project is marked Suggested, and Save saves it", async () => {
  using app = await start({});
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  expect(app.shows("id:sources-project-suggested")).toBe(true);
  expect(app.texts()).toContain("northwind/projects/1 · 238 items · 5 statuses");
  for (const key of ["assigned", "authored", "reviews"]) {
    expect(app.accessibility(`id:sources-mine-${key}`)?.checked).toBe("true");
  }
  await app.waitUntil(() => app.texts().includes("5 open in 2 repositories"));
  expect(app.texts()).toContain("none right now");
  expect(app.accessibility("id:sources-host-local")?.checked).toBe("true");
  await app.waitUntil(() => app.texts().includes("signed in as demo-dev"));
  await app.press("id:sources-save");
  await app.waitUntil(() => !app.shows("id:sources-sheet"));
  await app.waitUntil(() => calls(app).some((call) => call.method === "board.sources.set"));
  const saved = calls(app).filter((call) => call.method === "board.sources.set");
  expect(saved).toHaveLength(1);
  expect(saved[0]!.input).toEqual({
    sources: { project: "northwind/projects/1", mine: { assigned: true, authored: true, reviews: true } },
    rev: 0,
  });
  await app.press("id:sources-open");
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  expect(app.shows("id:sources-project-suggested")).toBe(false);
});

test("Change validates one read, normalizes a GitHub URL, and Save adds the project", async () => {
  using app = await start({});
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  await app.press("id:sources-project-change");
  await app.waitFor("id:sources-project-input");
  await app.clear("id:sources-project-input");
  await app.type("id:sources-project-input", "https://github.com/orgs/acme/projects/7");
  await app.press("id:sources-project-confirm");
  await app.waitUntil(() => app.texts().includes("Acme roadmap"));
  expect(app.shows("id:sources-project-editor")).toBe(false);
  expect(app.shows("id:sources-project-suggested")).toBe(false);
  expect(app.texts()).toContain("acme/projects/7 · 42 items · 2 statuses");
  await app.waitUntil(() => calls(app).some((call) => call.method === "board.project" && call.input.project === "acme/projects/7"));
  const checks = calls(app).filter((call) => call.method === "board.project" && call.input.project === "acme/projects/7");
  expect(checks).toHaveLength(1);
  await app.press("id:sources-save");
  await app.waitUntil(() => !app.shows("id:sources-sheet"));
  await app.waitUntil(() => calls(app).filter((call) => call.method === "board.sources.set").length === 1);
  expect(calls(app).filter((call) => call.method === "board.sources.set")[0]!.input).toEqual({
    sources: { project: "acme/projects/7", mine: { assigned: true, authored: true, reviews: true } },
    rev: 0,
  });
});

test("an invalid project name and an unknown project show an inline error and add nothing", async () => {
  using app = await start({});
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  await app.press("id:sources-project-change");
  await app.waitFor("id:sources-project-input");
  await app.clear("id:sources-project-input");
  await app.type("id:sources-project-input", "not a project");
  await app.press("id:sources-project-confirm");
  await app.waitFor("id:sources-project-field-error");
  expect(app.texts()).toContain("Use owner/projects/N or a GitHub project URL");
  expect(calls(app).some((call) => call.method === "board.project" && call.input.project === "not a project")).toBe(false);
  await app.clear("id:sources-project-input");
  await app.type("id:sources-project-input", "acme/projects/999");
  await app.press("id:sources-project-confirm");
  await app.waitUntil(() => app.texts().includes("Not found or no access"));
  expect(app.shows("id:sources-project-editor")).toBe(true);
  expect(app.texts()).toContain("Aurora v2");
});

test("Clear removes the saved project on Save, and a cleared project reopens as Suggested", async () => {
  using app = await start({ sources: { project: "acme/projects/7" } });
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Acme roadmap"));
  expect(app.shows("id:sources-project-suggested")).toBe(false);
  await app.press("id:sources-project-clear");
  await app.waitUntil(() => app.texts().includes("No project"));
  expect(app.shows("id:sources-project-add")).toBe(true);
  await app.press("id:sources-save");
  await app.waitUntil(() => !app.shows("id:sources-sheet"));
  await app.waitUntil(() => calls(app).filter((call) => call.method === "board.sources.set").length === 1);
  expect(calls(app).filter((call) => call.method === "board.sources.set")[0]!.input).toEqual({
    sources: { project: null, mine: { assigned: true, authored: true, reviews: true } },
    rev: 0,
  });
  await app.press("id:sources-open");
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  expect(app.shows("id:sources-project-suggested")).toBe(true);
});

test("Your items switches save with the rev the sheet was shown", async () => {
  using app = await start({
    sources: { project: "northwind/projects/1", mine: { assigned: true, authored: true, reviews: true } },
  });
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  expect(app.enabled("id:sources-save")).toBe(false);
  await app.press("id:sources-mine-reviews");
  expect(app.accessibility("id:sources-mine-reviews")?.checked).toBe("false");
  expect(app.enabled("id:sources-save")).toBe(true);
  await app.press("id:sources-save");
  await app.waitUntil(() => !app.shows("id:sources-sheet"));
  await app.waitUntil(() => calls(app).some((call) => call.method === "board.sources.set"));
  expect(calls(app).filter((call) => call.method === "board.sources.set")[0]!.input).toEqual({
    sources: { project: "northwind/projects/1", mine: { assigned: true, authored: true, reviews: false } },
    rev: 0,
  });
});

test("stale_rev re-reads, shows the message, keeps the draft and saves again with the new rev", async () => {
  using app = await start({ stale: true });
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  await app.press("id:sources-mine-assigned");
  await app.waitUntil(() => app.accessibility("id:sources-mine-assigned")?.checked === "false");
  await app.press("id:sources-save");
  await app.waitUntil(() => app.texts().includes("Changed on another device. Review and save again"));
  expect(app.shows("id:sources-sheet")).toBe(true);
  const gets = () => calls(app).filter((call) => call.method === "board.sources.get").length;
  // The Board's probe of the host, the sheet's read and the re-read after stale_rev.
  expect(gets()).toBe(3);
  expect(app.enabled("id:sources-save")).toBe(true);
  await app.press("id:sources-save");
  await app.waitUntil(() => !app.shows("id:sources-sheet"));
  const sets = calls(app).filter((call) => call.method === "board.sources.set");
  expect(sets).toHaveLength(2);
  expect(sets[0]!.input.rev).toBe(0);
  expect(sets[1]!.input.rev).toBe(1);
  expect(sets[1]!.input.sources).toEqual({
    project: "northwind/projects/1",
    mine: { assigned: false, authored: true, reviews: true },
  });
});

test("the reader host is chosen per device, switching re-reads its sources, and the choice persists", async () => {
  using app = await start({ twoHosts: true });
  await app.waitFor("id:sources-project-row");
  await app.waitFor("id:sources-host-buildbox");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  expect(app.accessibility("id:sources-host-local")?.checked).toBe("true");
  expect(app.accessibility("id:sources-host-buildbox")?.checked).toBe("false");
  expect(app.texts()).toContain("Read with gh on studio");
  await app.press("id:sources-host-buildbox");
  await app.waitUntil(() => app.texts().includes("Acme roadmap"));
  expect(app.accessibility("id:sources-host-buildbox")?.checked).toBe("true");
  expect(app.accessibility("id:sources-mine-assigned")?.checked).toBe("false");
  expect(app.accessibility("id:sources-mine-authored")?.checked).toBe("false");
  expect(app.accessibility("id:sources-mine-reviews")?.checked).toBe("true");
  expect(app.texts().some((text) => text.includes("Change the account with gh auth switch on"))).toBe(true);
  await app.waitUntil(() => prefs(app)?.readerHostId === "buildbox");
  await app.waitUntil(() => calls(app).some((call) => call.host === "buildbox" && call.method === "board.sources.get"));
  // Cancel discards nothing about the device choice; reopening reads buildbox again.
  await app.press("id:sources-cancel");
  await app.waitUntil(() => !app.shows("id:sources-sheet"));
  const remoteGets = calls(app).filter((call) => call.host === "buildbox" && call.method === "board.sources.get").length;
  await app.press("id:sources-open");
  await app.waitFor("id:sources-host-buildbox");
  await app.waitUntil(() => app.texts().includes("Acme roadmap"));
  await app.waitUntil(() => calls(app).filter((call) => call.host === "buildbox" && call.method === "board.sources.get").length > remoteGets);
  expect(app.accessibility("id:sources-host-buildbox")?.checked).toBe("true");
  expect(prefs(app)?.readerHostId).toBe("buildbox");
});

test("a host that keeps the Board fresh is the default reader and says so; each host is asked once", async () => {
  using app = await start({ twoHosts: true, refreshing: true });
  await app.waitFor("id:sources-host-buildbox");
  await app.waitUntil(() => app.accessibility("id:sources-host-buildbox")?.checked === "true");
  await app.waitUntil(() => app.texts().includes("Acme roadmap"));
  expect(app.accessibility("id:sources-host-local")?.checked).toBe("false");
  expect(app.shows("id:sources-host-fresh-buildbox")).toBe(true);
  expect(app.texts()).toContain("Keeps the Board fresh every 5 minutes");
  expect(app.shows("id:sources-host-fresh-local")).toBe(false);
  // The sheet read buildbox's sources for its form; the probe is the same one call (never a second).
  expect(calls(app).filter((call) => call.host === "buildbox" && call.method === "board.sources.get").length).toBeLessThanOrEqual(2);
});

test("the device's own pick wins over a host that keeps the Board fresh; that host is asked once per connection, not per opening", async () => {
  using app = await start({ twoHosts: true, refreshing: true }, { storage: { [PREFS_KEY]: JSON.stringify({ readerHostId: "local" }) } });
  await app.waitFor("id:sources-host-buildbox");
  await app.waitUntil(() => app.shows("id:sources-host-fresh-buildbox"));
  await app.waitUntil(() => app.accessibility("id:sources-host-local")?.checked === "true");
  const asked = () => calls(app).filter((call) => call.host === "buildbox" && call.method === "board.sources.get").length;
  await app.wait(500);
  const settled = asked();
  expect(settled).toBeGreaterThanOrEqual(1);
  // Opening the sheet again reads its reader host, not the others again.
  await app.press("id:sources-cancel");
  await app.waitUntil(() => !app.shows("id:sources-sheet"));
  await app.press("id:sources-open");
  await app.waitFor("id:sources-host-buildbox");
  await app.waitUntil(() => app.shows("id:sources-host-fresh-buildbox"));
  await app.wait(500);
  expect(app.accessibility("id:sources-host-local")?.checked).toBe("true");
  expect(asked()).toBe(settled);
});

test("a saved reader host loads on a fresh launch", async () => {
  using app = await start({ twoHosts: true }, { storage: { [PREFS_KEY]: JSON.stringify({ readerHostId: "buildbox" }) } });
  await app.waitFor("id:sources-host-buildbox");
  await app.waitUntil(() => app.texts().includes("Acme roadmap"));
  expect(app.accessibility("id:sources-host-buildbox")?.checked).toBe("true");
  expect(app.texts().some((text) => text.includes("Read with gh on Build box"))).toBe(true);
});

test("owners set on the host show as a muted line, and nothing while none are set", async () => {
  using limited = await start({ owners: ["northwind", "harbor"] });
  await limited.waitFor("id:sources-owners");
  expect(limited.texts()).toContain("Only northwind and harbor repositories · set on this host");
  using unset = await start({});
  await unset.waitFor("id:sources-project-row");
  await unset.waitUntil(() => unset.texts().includes("Aurora v2"));
  expect(unset.shows("id:sources-owners")).toBe(false);
});

test("the outdated host says to update and disables Save", async () => {
  using app = await start({ outdated: true });
  await app.waitFor("id:sources-outdated");
  expect(app.texts()).toContain("Update Hoorse on this host to use the Board");
  expect(app.enabled("id:sources-save")).toBe(false);
  expect(app.shows("id:sources-project-row")).toBe(false);
});

// ---- Repositories (PLAN-v2 §1.6) ----

test("Repositories: the derived ones show as Suggested with the last read's counts; untouched, Save sends no repos", async () => {
  using app = await start({});
  await app.waitFor("id:sources-repos-group");
  await app.waitFor("id:sources-repo-northwind/aurora");
  expect(app.shows("id:sources-repo-suggested-northwind/aurora")).toBe(true);
  await app.waitUntil(() => app.texts().includes("all open PRs · 13 open"));
  expect(app.texts()).toContain("your PRs · 4 open");
  expect(app.texts()).toContain("all open PRs · 0 open");
  await app.press("id:sources-save");
  await app.waitUntil(() => calls(app).some((call) => call.method === "board.sources.set"));
  expect("repos" in calls(app).find((call) => call.method === "board.sources.set")!.input.sources).toBe(false);
});

test("Repositories: switch one off, change a scope and add one by URL; Save sends the list", async () => {
  using app = await start({ sources: { project: "northwind/projects/1" } });
  await app.waitFor("id:sources-repo-northwind/docs");
  expect(app.enabled("id:sources-save")).toBe(false);
  await app.press("id:sources-repo-on-northwind/docs");
  await app.press("id:sources-repo-scope-northwind/aurora");
  await app.press("id:sources-repo-scope-northwind/aurora-mine");
  await app.press("id:sources-repo-add");
  await app.waitFor("id:sources-repo-input");
  await app.type("id:sources-repo-input", "harbor");
  await app.press("id:sources-repo-confirm");
  await app.waitUntil(() => app.texts().includes("Use owner/name or a GitHub repository URL"));
  await app.clear("id:sources-repo-input");
  await app.type("id:sources-repo-input", "https://github.com/northwind/billing");
  await app.press("id:sources-repo-confirm");
  await app.waitFor("id:sources-repo-northwind/billing");
  // A new repository is checked by the next read; its row says so.
  expect(app.texts()).toContain("all open PRs · checked on the next read");
  expect(app.shows("id:sources-repo-suggested-northwind/aurora")).toBe(false);
  await app.press("id:sources-save");
  await app.waitUntil(() => calls(app).some((call) => call.method === "board.sources.set"));
  expect(calls(app).find((call) => call.method === "board.sources.set")!.input.sources.repos).toEqual([
    { repo: "northwind/aurora", prs: "mine" },
    { repo: "northwind/harbor-api", prs: "mine" },
    { repo: "northwind/billing", prs: "all" },
  ]);
});

test("Repositories: a saved one GitHub doesn't know shows its error as its note", async () => {
  using app = await start({ sources: { project: "northwind/projects/1", repos: [{ repo: "northwind/gone", prs: "all" }] } });
  await app.waitFor("id:sources-repo-northwind/gone");
  await app.waitUntil(() => app.texts().includes("Not found or no access"));
  expect(app.shows("id:sources-repo-suggested-northwind/gone")).toBe(false);
});

test("Repositories: an older host answers no repos key, so the group is hidden and Save never sends repos", async () => {
  using app = await start({ sourcesWithoutRepos: true, sources: { project: "northwind/projects/1" } });
  await app.waitFor("id:sources-project-row");
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  expect(app.shows("id:sources-repos-group")).toBe(false);
  expect(calls(app).some((call) => call.method === "board.pulls")).toBe(false);
  await app.press("id:sources-mine-reviews");
  await app.press("id:sources-save");
  await app.waitUntil(() => calls(app).some((call) => call.method === "board.sources.set"));
  expect("repos" in calls(app).find((call) => call.method === "board.sources.set")!.input.sources).toBe(false);
});