// Headless tests of the Automations screen over the ext fixtures (no daemon).
//   nsh test src/features/automations/dev/automations.test.tsx
import { expect, open, test } from "nsh/test";
import { warmUp } from "../../../testing/warm-up";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800 };
const at = (storage: Record<string, string> = {}) => ({ ...WINDOW, storage });
const ROUTE = "@hoorse:dev/automations-route";

await warmUp(ENTRY, at());

type App = Awaited<ReturnType<typeof open>>;
/** The shell's current route, as the dev entry records it. */
const routeNow = (app: App) => JSON.parse(app.storage()["@hoorse:dev/automations-route-now"] ?? "null") as Record<string, unknown> | null;
const routeIs = (app: App, expected: Record<string, unknown>) => JSON.stringify(routeNow(app)) === JSON.stringify(expected);

test("lists active and done automations, newest first, with the toolbar (no New automation)", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:automation-row-aut_fx_standup");
  const texts = app.texts();
  for (const label of ["Automations", "Active", "Done", "Refresh", "All hosts"]) expect(texts).toContain(label);
  expect(texts).not.toContain("New automation");
  expect(app.shows("id:automations-new")).toBe(false);
  expect(texts).toContain("Morning standup notes");
  expect(texts).toContain("Check dependency updates");
  expect(texts).not.toContain("Cut the release branch");
  expect(texts).toContain("Prompt the creating session · studio");
  expect(texts).toContain("Code Mode · studio");
  expect(texts).toContain("Runs: 12");
  expect(texts).toContain("Expires: Never");
  // Newest first: standup (20 days old) after deps (9 days old).
  const deps = app.layout("id:automation-row-aut_fx_deps")!;
  const standup = app.layout("id:automation-row-aut_fx_standup")!;
  expect(deps.y < standup.y).toBe(true);
  // Toolbar and list geometry (padding 12×24; the card inset 24).
  expect(app.layout("id:automations-card")?.x).toBe((app.layout("id:automations-list")?.x ?? 0) + 24);
  await app.press("id:automations-filter-ended");
  await app.waitFor("id:automation-row-aut_fx_release");
  expect(app.shows("id:automation-row-aut_fx_standup")).toBe(false);
  expect(app.texts()).toContain("Prompt a new general subagent · studio");
  app.dispose();
});

test("the host filter narrows to one host; an offline host shows Host offline", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automations-host-filter-trigger");
  await app.waitFor("id:automations-host-filter-item-buildbox");
  await app.press("id:automations-host-filter-item-buildbox");
  await app.waitFor("id:automations-empty");
  expect(app.texts()).toContain("Host offline");
  expect(app.enabled("id:automations-refresh")).toBe(false);
  await app.press("id:automations-host-filter-trigger");
  await app.press("id:automations-host-filter-item-local");
  await app.waitFor("id:automation-row-aut_fx_standup");
  // One host chosen: rows drop the " · host" suffix.
  expect(app.texts()).toContain("Prompt the creating session");
  app.dispose();
});

test("opening the host filter retries an offline host", async () => {
  const app = await open(ENTRY, at({ "@hoorse:dev/automations-hosts": "reconnects" }));
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automations-host-filter-trigger");
  await app.waitFor("id:automations-host-filter-item-buildbox");
  await app.press("id:automations-host-filter-item-buildbox");
  await app.waitFor("label:Filter: Build box");
  // Build box came back: its list and enabled Refresh, not "Host offline".
  await app.waitFor("id:automation-row-aut_fx_standup");
  expect(app.enabled("id:automations-refresh")).toBe(true);
  expect(app.texts()).not.toContain("Host offline");
  app.dispose();
});

test("details read the automation and its sessions; Close dismisses", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automation-row-aut_fx_standup");
  await app.waitFor("id:automation-detail-sheet");
  for (const label of ["Automation details", "Trigger", "Action", "Runs", "Location", "Cron expression", "0 9 * * 1-5", "Summarize yesterday's commits", "Creating and target session", "Automation ID", "aut_fx_standup"]) {
    expect(app.texts()).toContain(label);
  }
  await app.waitUntil(() => app.texts().includes("Add jittered retries to the webhook dispatcher (ses_fx_working)"));
  expect(app.texts()).toContain("Go to session");
  await app.press("id:automation-detail-close");
  await app.waitUntil(() => !app.shows("id:automation-detail-sheet"));
  app.dispose();
});

test("the detail read error offers a full-width Retry details action", async () => {
  const app = await open(ENTRY, at({ "@hoorse:dev/automations-data": "detail-error" }));
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automation-row-aut_fx_standup");
  const retry = "role:button[Retry details]";
  await app.waitFor(retry);
  // The default 520 pt desktop card has a 1 pt border and a 24 pt content inset on each side.
  expect(app.layout(retry)!.width).toBe(470);
  await app.press(retry);
  await app.waitFor(retry, { state: "gone" });
  app.dispose();
});

const DETAIL = "@hoorse:dev/automations-detail";
const DETAIL_READS = "@hoorse:dev/automations-detail-reads";
const SESSION_READS = "@hoorse:dev/automations-session-reads";
const STEP = "@hoorse:dev/automations-detail-step";
const LINK = "Add jittered retries to the webhook dispatcher (ses_fx_working)";

async function openStandup(app: App) {
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automation-row-aut_fx_standup");
  await app.waitFor("id:automation-detail-sheet");
}

test("the details are read once on opening; another host's connection changing reads nothing again", async () => {
  const app = await open(ENTRY, at({ [DETAIL]: "churn" }));
  await openStandup(app);
  await app.waitUntil(() => app.texts().includes(LINK));
  expect(app.storage()[DETAIL_READS]).toBe("1");
  const sessionReads = app.storage()[SESSION_READS];
  await app.waitUntil(() => app.storage()[STEP] === "churned");
  await app.wait(300);
  expect(app.storage()[DETAIL_READS]).toBe("1");
  expect(app.storage()[SESSION_READS]).toBe(sessionReads);
  app.dispose();
});

test("the details are read again when the host reconnects", async () => {
  const app = await open(ENTRY, at({ [DETAIL]: "reconnect" }));
  await openStandup(app);
  await app.waitUntil(() => app.storage()[STEP] === "reconnected");
  await app.waitUntil(() => app.storage()[DETAIL_READS] === "2");
  app.dispose();
});

test("the detail error stays up while Retry details reads again", async () => {
  const app = await open(ENTRY, at({ [DETAIL]: "slow-retry" }));
  await openStandup(app);
  const retry = "role:button[Retry details]";
  await app.waitFor(retry);
  expect(app.texts()).toContain("Could not read details");
  await app.press(retry);
  expect(app.storage()[DETAIL_READS]).toBe("2");
  expect(app.shows(retry)).toBe(true);
  expect(app.texts()).toContain("Could not read details");
  await app.waitFor(retry, { state: "gone" });
  expect(app.texts()).not.toContain("Could not read details");
  app.dispose();
});

test("Retry details does nothing while the host is offline", async () => {
  const app = await open(ENTRY, at({ [DETAIL]: "offline-error" }));
  await openStandup(app);
  const retry = "role:button[Retry details]";
  await app.waitFor(retry);
  await app.waitUntil(() => app.storage()[STEP] === "offline");
  await app.press(retry);
  await app.wait(300);
  expect(app.storage()[DETAIL_READS]).toBe("1");
  expect(app.shows(retry)).toBe(true);
  app.dispose();
});

test("Go to session closes the sheet and opens the session", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automation-row-aut_fx_standup");
  await app.waitFor("role:button[Go to session: Creating and target session]");
  await app.press("role:button[Go to session: Creating and target session]");
  await app.waitFor("id:route-session");
  expect(app.shows("id:automation-detail-sheet")).toBe(false);
  expect(routeNow(app)).toEqual({ kind: "session", hostId: "local", sessionId: "ses_fx_working" });
  app.dispose();
});

test("an archived session opens on its archived route", async () => {
  const app = await open(ENTRY, at({ "@hoorse:dev/automations-data": "archived" }));
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automation-row-aut_fx_standup");
  await app.waitFor("role:button[Go to session: Target session]");
  await app.press("role:button[Go to session: Target session]");
  await app.waitUntil(() => routeNow(app)?.kind === "session");
  expect(routeNow(app)).toEqual({ kind: "session", hostId: "local", sessionId: "ses_fx_archived", archived: true });
  expect(app.shows("id:automation-detail-sheet")).toBe(false);
  app.dispose();
});

test("pause, resume and delete from the row menu", async () => {
  const app = await open(ENTRY, at());
  await app.waitFor("id:automation-menu-aut_fx_standup");
  await app.press("id:automation-menu-aut_fx_standup");
  await app.waitFor("id:automation-pause-aut_fx_standup");
  expect(app.texts()).toContain("View automation");
  expect(app.layout("role:menu")?.width).toBe(220);
  await app.press("id:automation-pause-aut_fx_standup");
  await app.waitUntil(() => app.texts().filter((t) => t === "Paused").length === 2);
  await app.waitUntil(() => !app.shows("role:menu"));
  await app.press("id:automation-menu-aut_fx_deps");
  await app.press("id:automation-resume-aut_fx_deps");
  await app.waitUntil(() => app.texts().filter((t) => t === "Paused").length === 1);
  await app.waitUntil(() => !app.shows("role:menu"));
  await app.press("id:automation-menu-aut_fx_deps");
  await app.press("id:automation-delete-aut_fx_deps");
  await app.waitFor("id:confirm-dialog");
  expect(app.texts()).toContain('Delete "Check dependency updates"? This cannot be undone.');
  await app.press("id:confirm-dialog-confirm");
  await app.waitUntil(() => !app.shows("id:automation-row-aut_fx_deps"));
  app.dispose();
});

test("an automation change reads its session's automatic Claude resumes again", async () => {
  const app = await open(ENTRY, at({ "@hoorse:dev/automations-pool-resume": "on" }));
  const rows = () => app.storage()["@hoorse:dev/automations-pool-resume-rows"];
  await app.waitFor("id:automation-menu-aut_fx_pool_resume");
  await app.waitUntil(() => rows() === "1");
  // Nothing tells the read that the resume was paused: the change itself reads it again.
  await app.press("id:automation-menu-aut_fx_pool_resume");
  await app.press("id:automation-pause-aut_fx_pool_resume");
  await app.waitUntil(() => rows() === "0", { timeout: 1_000 });
  await app.waitUntil(() => !app.shows("role:menu"));
  await app.press("id:automation-menu-aut_fx_pool_resume");
  await app.press("id:automation-resume-aut_fx_pool_resume");
  await app.waitUntil(() => rows() === "1", { timeout: 1_000 });
  await app.waitUntil(() => !app.shows("role:menu"));
  // Deleting the resume: the session has none left.
  await app.press("id:automation-menu-aut_fx_pool_resume");
  await app.press("id:automation-delete-aut_fx_pool_resume");
  await app.waitFor("id:confirm-dialog");
  await app.press("id:confirm-dialog-confirm");
  await app.waitUntil(() => rows() === "0", { timeout: 1_000 });
  app.dispose();
});

test("without automation.manage: no row menu", async () => {
  const app = await open(ENTRY, at({ "@hoorse:dev/automations-grants": "read-only" }));
  await app.waitFor("id:automation-row-aut_fx_standup");
  expect(app.shows("id:automation-menu-aut_fx_standup")).toBe(false);
  app.dispose();
});

test("empty lists", async () => {
  const app = await open(ENTRY, at({ "@hoorse:dev/automations-data": "empty" }));
  await app.waitFor("id:automations-empty");
  expect(app.texts()).toContain("No active automations");
  expect(app.texts()).toContain("Ask an agent to send a prompt or run Code Mode on a timer.");
  await app.press("id:automations-filter-ended");
  await app.waitUntil(() => app.texts().includes("No completed automations"));
  expect(app.texts()).not.toContain("Ask an agent to send a prompt or run Code Mode on a timer.");
  app.dispose();
});

test("a session's automations on its host (the route's params), then Show all on this host", async () => {
  const app = await open(
    ENTRY,
    at({ [ROUTE]: JSON.stringify({ kind: "host-automations", hostId: "local", sessionId: "ses_fx_working", status: "ended" }) }),
  );
  await app.waitFor("id:automations-scope");
  expect(app.texts()).toContain("Created by this session");
  // The route's status "ended" opens on Done; the host route still offers the host filter.
  expect(app.shows("id:automations-host-filter-trigger")).toBe(true);
  await app.waitFor("id:automation-row-aut_fx_release");
  expect(app.accessibility("id:automations-filter-ended")?.pressed).toBe("true");
  await app.press("id:automations-filter-active");
  await app.waitFor("id:automation-row-aut_fx_standup");
  expect(app.shows("id:automation-row-aut_fx_deps")).toBe(false);
  // Show all replaces the route without the session, keeping the filter.
  await app.press("id:automations-show-all");
  await app.waitUntil(() => !app.shows("id:automations-scope"));
  await app.waitFor("id:automation-row-aut_fx_deps");
  await app.waitUntil(() => routeIs(app, { kind: "host-automations", hostId: "local", status: "runnable" }));
  app.dispose();
});

test("switching hosts from a host's automations keeps the status", async () => {
  const app = await open(ENTRY, at({ [ROUTE]: JSON.stringify({ kind: "host-automations", hostId: "local" }) }));
  await app.waitFor("id:automation-row-aut_fx_standup");
  await app.press("id:automations-filter-ended");
  await app.waitFor("id:automation-row-aut_fx_release");
  await app.press("id:automations-host-filter-trigger");
  await app.press("id:automations-host-filter-item-buildbox");
  await app.waitUntil(() => routeIs(app, { kind: "host-automations", hostId: "buildbox", status: "ended" }));
  await app.waitFor("id:automations-empty");
  expect(app.accessibility("id:automations-filter-ended")?.pressed).toBe("true");
  await app.press("id:automations-host-filter-trigger");
  await app.press("id:automations-host-filter-item-__all_hosts__");
  await app.waitUntil(() => routeIs(app, { kind: "automations", status: "ended" }));
  await app.waitFor("id:automation-row-aut_fx_release");
  expect(app.accessibility("id:automations-filter-ended")?.pressed).toBe("true");
  app.dispose();
});

const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD_SPLIT = { platform: "ios" as const, width: 375, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_PORTRAIT = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { platform: "ios" as const, width: 1194, height: 834, safeArea: { top: 24, bottom: 20 } };

async function ready(app: App) {
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:automation-row-aut_fx_standup");
}

test("compact (Android phone & iPad Split View): CompactHeader, 12 pt side inset, 44 pt row menu, detail sheet", async () => {
  for (const viewport of [ANDROID, IPAD_SPLIT]) {
    const app = await open(ENTRY, viewport);
    await ready(app);
    expect(app.shows("id:compact-header")).toBe(true);
    expect(app.layout("id:automations-card")?.x).toBe((app.layout("id:automations-list")?.x ?? 0) + 12);
    const menu = app.layout("id:automation-menu-aut_fx_standup")!;
    expect(menu.width).toBe(44);
    expect(menu.height).toBe(44);
    // Detail opens as a bottom sheet and closes cleanly.
    await app.press("id:automation-row-aut_fx_standup");
    await app.waitFor("id:automation-detail-sheet");
    expect(app.texts()).toContain("Automation details");
    await app.press("id:automation-detail-close");
    await app.waitUntil(() => !app.shows("id:automation-detail-sheet"));
    app.dispose();
  }
});

test("iPad wide (portrait 834 & landscape 1194): ScreenHeader, 24 pt side inset, 32 pt row menu", async () => {
  for (const viewport of [IPAD_PORTRAIT, IPAD_LANDSCAPE]) {
    const app = await open(ENTRY, viewport);
    await ready(app);
    expect(app.shows("id:compact-header")).toBe(false);
    expect(app.layout("id:automations-card")?.x).toBe((app.layout("id:automations-list")?.x ?? 0) + 24);
    const menu = app.layout("id:automation-menu-aut_fx_standup")!;
    expect(menu.width).toBe(32);
    expect(menu.height).toBe(32);
    app.dispose();
  }
});


test("weights: automation regular lines are 450; the name stays 550", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:automation-row-aut_fx_standup");
  expect(app.spanStyle("id:automation-row-aut_fx_standup >> text:Prompt the creating session · studio").fontWeight).toBe(450);
  expect(app.spanStyle("id:automation-row-aut_fx_standup >> text:Morning standup notes").fontWeight).toBe(550);
  // Control labels keep their weight inside the wrapped view: the status segmented control's labels stay 350.
  expect(app.spanStyle("id:automations-filter >> text:Active").fontWeight).toBe(350);
  expect(app.spanStyle("id:automations-filter >> text:Done").fontWeight).toBe(350);
  app.dispose();
});
