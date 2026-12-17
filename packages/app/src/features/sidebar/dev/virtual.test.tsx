// Headless tests of the virtualized session list over the "large" fixture (dev/large-fixture.ts:
// 500+ sessions): only the rows near the viewport exist, scrolling binds the ones coming into view,
// the selected row is brought into view, a big group's Show more, and inserts above the viewport
// keep the reader's place (Show less: states.test.tsx). The driver scrolls 10 pt a frame, so these
// move about a thousand points, not the whole list.
//   nsh test src/features/sidebar/dev/virtual.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { clock: {}, platform: "macos" as const, width: 1200, height: 800, storage: { "@hoorse:dev/sidebar-scenario": "large" } };
const row = (id: string) => `id:sidebar-session-row-${id}`;
const aurora = (index: number) => `ses_fx_aurora_${String(index).padStart(3, "0")}`;
const harbor = (index: number) => `ses_fx_harbor_${String(index).padStart(3, "0")}`;
const labDone = (index: number) => `ses_fx_labDone_${String(index).padStart(3, "0")}`;
const rendered = (app: App, prefix: string) => app.texts().filter((text) => text.startsWith(prefix)).length;
/** The 320 Aurora and 120 harbor-api idle rows, which the Idle group interleaves newest first. */
const tasks = (app: App) => rendered(app, "Aurora task") + rendered(app, "Harbor task");

/** Whether all of the row shows inside the list's viewport. */
function inView(app: App, selector: string): boolean {
  const list = app.layout("id:sidebar-scroll");
  const item = app.layout(selector);
  if (!list || !item || item.hidden) return false;
  return item.y >= list.y - 0.5 && item.y + item.height <= list.y + list.height + 0.5;
}

/** The large fixture. Its first rows are the attention groups' (Needs You, Ready to review, Working) and the Idle group follows. */
async function openLarge(): Promise<App> {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor(row("ses_fx_timeline"), { timeout: 10_000 });
  return app;
}

test("only the rows near the viewport are laid out, of 500+", async () => {
  const app = await openLarge();
  const shown = tasks(app);
  expect(shown).toBeGreaterThan(2);
  expect(shown).toBeLessThan(40);
  expect(app.count(row(aurora(319)))).toBe(0);
  expect(app.count(row(harbor(119)))).toBe(0);
  expect(rendered(app, "Lab experiment")).toBe(0);
  // Status headers lay out with their rows; one Sessions header leads the list.
  expect(app.shows("label:Needs You group")).toBe(true);
  expect(app.shows("id:sidebar-sessions-header")).toBe(true);
  app.dispose();
});

test("scrolling binds the rows that come into view and lets the ones that leave go", async () => {
  const app = await openLarge();
  expect(app.count(row(aurora(60)))).toBe(0);
  await app.scroll("id:sidebar-scroll", 1200);
  await app.waitUntil(() => inView(app, row(aurora(5))));
  await app.waitUntil(() => app.count(row("ses_fx_permission")) === 0);
  expect(tasks(app)).toBeLessThan(40);
  app.dispose();
});

test("Cmd+] and Cmd+1 bring the selected row into view", async () => {
  const app = await openLarge();
  await app.keyboard.press("mod+1");
  await app.waitUntil(() => app.accessibility(row("ses_fx_timeline"))?.selected === true);
  // Fifteen rows down is well below the viewport; each step reveals the row it selects.
  for (let i = 0; i < 15; i++) await app.keyboard.press("mod+]");
  await app.waitUntil(() => app.accessibility(row(aurora(2)))?.selected === true);
  expect(inView(app, row(aurora(2)))).toBe(true);
  // The first target (the first Needs You session, at the top) is out of view above now.
  expect(inView(app, row("ses_fx_timeline"))).toBe(false);
  await app.keyboard.press("mod+1");
  await app.waitUntil(() => app.accessibility(row("ses_fx_timeline"))?.selected === true);
  await app.waitUntil(() => inView(app, row("ses_fx_timeline")));
  app.dispose();
});

test("a row opened while the list is scrolled away from it comes back into view", async () => {
  const app = await openLarge();
  await app.scroll("id:sidebar-scroll", 1200);
  await app.waitUntil(() => app.count(row("ses_fx_permission")) === 0);
  // Cmd+2 opens the second target (the permission request), far above.
  await app.keyboard.press("mod+2");
  await app.waitUntil(() => inView(app, row("ses_fx_permission")));
  app.dispose();
});

// The driver scrolls 10 pt a frame over 500+ rows: 34-38 s on a busy host, past the 30 s default.
test("Show more lists a big group's 80 done rows, laying out only those in reach", async () => {
  const app = await openLarge();
  // Fold the Idle group's 440 rows away: the Done group's header is next, collapsed with its count.
  await app.scroll("id:sidebar-scroll", 600);
  await app.waitUntil(() => inView(app, "id:sidebar-status-group-idle"));
  await app.press("id:sidebar-status-group-idle");
  await app.waitUntil(() => inView(app, "id:sidebar-status-group-done"));
  expect(app.accessibility("id:sidebar-status-group-done")?.label).toBe("Done group, 82 sessions");
  expect(app.accessibility("id:sidebar-status-group-count-done")?.name).toBe("82");
  // Open Done: its preview shows seven rows, with Show more for the rest.
  await app.press("id:sidebar-status-group-done");
  await app.waitFor("label:Show more");
  expect(app.accessibility("id:sidebar-status-group-done")?.label).toBe("Done group");
  expect(app.count("id:sidebar-status-group-count-done")).toBe(0);
  expect(rendered(app, "Lab experiment")).toBeLessThan(8);
  await app.press("label:Show more");
  await app.waitUntil(() => rendered(app, "Lab experiment") > 8);
  expect(rendered(app, "Lab experiment")).toBeLessThan(40);
  expect(app.count(row(labDone(70)))).toBe(0);
  // Scrolled into the expanded group, the rows near the top are released and only those in reach stay laid out.
  for (let step = 0; step < 3 && app.count(row(labDone(0))) > 0; step++) await app.scroll("id:sidebar-scroll", 1200);
  await app.waitUntil(() => app.count(row(labDone(0))) === 0);
  expect(rendered(app, "Lab experiment")).toBeLessThan(40);
  app.dispose();
}, 120_000);

test("a session created above the viewport keeps the visible rows in place", async () => {
  const app = await openLarge();
  // The keyboard walks 40 rows down (each step reveals its row); a driver scroll that far would outlast the test.
  await app.keyboard.press("mod+1");
  for (let i = 0; i < 40; i++) await app.keyboard.press("mod+]");
  const anchor = row(harbor(14));
  await app.waitUntil(() => app.accessibility(anchor)?.selected === true);
  await app.waitUntil(() => inView(app, anchor));
  const before = app.layout(anchor)!.y;
  await app.host.send("dev.sidebar.insert", { directory: "/Users/demo/code/aurora", title: "Inserted above" });
  await app.wait(200);
  expect(Math.abs(app.layout(anchor)!.y - before)).toBeLessThan(1);
  // It was listed: at the top of its group, where the reader is not.
  expect(app.texts()).not.toContain("Inserted above");
  await app.keyboard.press("mod+1");
  await app.waitUntil(() => app.texts().includes("Inserted above"));
  app.dispose();
});
