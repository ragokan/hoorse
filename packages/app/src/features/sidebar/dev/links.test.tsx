// A session row's links line (SessionRow's LinksLine): the kind glyph and #number of each link in the session's Work
// record, as many as fit its width (six at most) and "+N" for the rest; no line without links. What a record change costs, and the list's cost with
// links on a third of 300 sessions.
//   nsh test src/features/sidebar/dev/links.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./Entry.tsx";
const row = (id: string) => `id:sidebar-session-row-${id}`;
const line = (id: string) => `id:sidebar-session-links-${id}`;

async function openScenario(scenario: string, width = 1200, height = 800): Promise<App> {
  const app = await open(ENTRY, { platform: "macos", width, height, storage: { "@hoorse:dev/sidebar-scenario": scenario } });
  await app.waitFor(row("ses_fx_timeline"), { timeout: 15_000 });
  return app;
}

/** The numbers the row's line shows, of `candidates`, in order. */
const linkTexts = (app: App, id: string, candidates: readonly string[]) => candidates.filter((text) => app.shows(`${line(id)} >> text:${text}`));
const NUMBERS = ["#77", "#80", "#81", "#82", "#90", "#91", "#201", "#205", "#640", "#702", "#703", "#706", "#712", "#713", "#715", "#718", "+1", "+2", "+3", "+4", "+5"];

const QUESTION = ["#77", "#80", "#81", "#82", "#90", "#91"];
const REVIEW = ["#640", "#702", "#703", "#706", "#712", "#713", "#715", "#718"];

/** The row's line shows a first part of `all` in order, then "+N" for the rest, and ends inside its own width. */
function expectFitted(app: App, id: string, all: readonly string[]): number {
  const shown = linkTexts(app, id, all);
  expect(shown).toEqual(all.slice(0, shown.length));
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThanOrEqual(all.length > 6 ? 5 : 6);
  const rest = all.length - shown.length;
  expect(linkTexts(app, id, ["+1", "+2", "+3", "+4", "+5", "+6", "+7"])).toEqual(rest > 0 ? [`+${rest}`] : []);
  const box = app.layout(line(id))!;
  const end = app.layout(`${line(id)} >> text:${rest > 0 ? `+${rest}` : shown.at(-1)}`)!;
  expect(end.x + end.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
  return shown.length;
}

test("a row shows as many of its links' numbers as fit, six at most, then +N; a row without links keeps two lines", async () => {
  using app = await openScenario("links");
  await app.waitFor(line("ses_fx_question"));
  await app.wait(300);
  expect(app.count(line("ses_fx_timeline"))).toBe(0);
  expect(linkTexts(app, "ses_fx_permission", NUMBERS)).toEqual(["#201"]);
  console.log("FIT mac default sidebar", JSON.stringify({ question: expectFitted(app, "ses_fx_question", QUESTION), review: expectFitted(app, "ses_fx_review", REVIEW) }));
  // No titles: the line is numbers only.
  expect(app.shows("text:Cache search results in Redis")).toBe(false);
  // The line adds one line to the row: a row with links is taller by it, a row without stays as it was.
  const plain = app.layout(row("ses_fx_timeline"))!.height;
  const linked = app.layout(row("ses_fx_permission"))!.height;
  const third = app.layout(line("ses_fx_permission"))!.height;
  expect(Math.abs(linked - plain - third)).toBeLessThan(1);
});

test("pressing a row with links, or its links line, opens the session", async () => {
  using app = await openScenario("links");
  await app.waitFor(line("ses_fx_question"));
  await app.press(line("ses_fx_question"));
  await app.waitUntil(() => app.accessibility(row("ses_fx_question"))?.selected === true);
  await app.press(row("ses_fx_review"));
  await app.waitUntil(() => app.accessibility(row("ses_fx_review"))?.selected === true);
  expect(app.accessibility(row("ses_fx_question"))?.selected).toBe(false);
});

test("the row's actions keep working: hover shows the … button and the right-click menu opens", async () => {
  using app = await openScenario("links");
  await app.waitFor(line("ses_fx_question"));
  await app.hover(row("ses_fx_question"));
  await app.waitFor("id:sidebar-session-kebab-ses_fx_question");
  await app.press("id:sidebar-session-kebab-ses_fx_question");
  await app.waitUntil(() => app.texts().includes("Archive"));
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.texts().includes("Archive"));
  await app.rightClick(line("ses_fx_question"));
  await app.waitUntil(() => app.texts().includes("Archive"));
});

const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
/** The drawer rests open: its panel is drawn. */
const drawerOpen = (app: App) => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;

test("Android phone: the line shows in the drawer; a long press on it opens the row's menu, a press opens the session", async () => {
  using app = await open(ENTRY, { ...ANDROID, storage: { "@hoorse:dev/sidebar-scenario": "links" } });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 });
  await app.waitUntil(() => drawerOpen(app) || app.shows("id:header-menu-button"));
  if (!drawerOpen(app)) await app.press("id:header-menu-button");
  await app.waitFor(line("ses_fx_question"));
  await app.wait(300);
  // The phone's drawer is wide enough for all six two-digit links, and for five three-digit ones and "+3".
  expect(expectFitted(app, "ses_fx_question", QUESTION)).toBe(6);
  expect(expectFitted(app, "ses_fx_review", REVIEW)).toBe(5);
  await app.longPress(line("ses_fx_question"));
  await app.waitUntil(() => app.texts().includes("Archive"));
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.texts().includes("Archive"));
  await app.press(line("ses_fx_review"));
  await app.waitUntil(() => (app.storage()["@hoorse:app/last-route"] ?? "").includes("ses_fx_review"));
}, 60_000);

/** The work the app did between two readings. */
function delta(app: App, before: ReturnType<App["workCounts"]>) {
  const after = app.workCounts();
  return {
    ops: after.ops - before.ops,
    commits: after.commits - before.commits,
    mountItems: after.mountItems - before.mountItems,
    layouts: after.layouts - before.layouts,
    textMeasures: after.textMeasures - before.textMeasures,
  };
}

test("a Work record change redraws that row's line only", async () => {
  using app = await openScenario("links");
  await app.wait(500);
  // The same links in a new record: nothing on screen changes.
  let before = app.workCounts();
  await app.host.send("dev.sidebar.work", { sessionID: "ses_fx_permission", links: [[201, "pr", "Billing schema v2: tables and backfill"]] });
  await app.wait(300);
  const same = delta(app, before);
  console.log("COST same-links", JSON.stringify(same));
  // One link more on one row: that row's line gains a number.
  before = app.workCounts();
  await app.host.send("dev.sidebar.work", { sessionID: "ses_fx_permission", links: [[201, "pr", "Billing schema v2: tables and backfill"], [205, "pr", "Read path"]] });
  await app.wait(500);
  const added = delta(app, before);
  console.log("COST one-more-link", JSON.stringify(added));
  expect(linkTexts(app, "ses_fx_permission", NUMBERS)).toEqual(["#201", "#205"]);
  expect(same.mountItems).toBe(0);
  expect(same.textMeasures).toBe(0);
  // One number's glyph and text, and the rows below moving down by the line's change; no other row's line again.
  expect(added.textMeasures).toBeLessThanOrEqual(2);
  expect(added.mountItems).toBeLessThan(16);
});

test("cost: mount and scroll with 300 sessions, a third with links", async () => {
  const started = Date.now();
  using app = await open(ENTRY, { platform: "macos", width: 1200, height: 800, storage: { "@hoorse:dev/sidebar-scenario": "links-300" } });
  await app.waitFor(row("ses_fx_aurora_000"), { timeout: 20_000 });
  await app.wait(300);
  const mountMs = Date.now() - started;
  const mounted = app.workCounts();
  console.log("COST mount", mountMs, "ms", JSON.stringify(mounted));
  const scrollStart = Date.now();
  const before = app.workCounts();
  for (let i = 0; i < 6; i++) await app.scroll("id:sidebar-scroll", 600);
  await app.wait(300);
  console.log("COST scroll 3600pt", Date.now() - scrollStart, "ms", JSON.stringify(delta(app, before)));
}, 60_000);
