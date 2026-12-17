// A half-answered question keeps its answer when its chat is left and reopened. Leaving the chat unmounts the
// screen, which would lose the picked option, the "Other" text, the second page's text and the page without a
// draft. Here: answer part of the fixture's three-page question, leave through nine other chats, come back, and
// expect everything restored, on the desktop layout and on a phone. The last two tests: a form answered elsewhere
// settles its draft away, and removing a host drops only its drafts (over FormDraftsEntry.tsx).
//   nsh test -j 1 src/features/session/dev/session.question-draft.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const FORMS_RECORD_KEY = "@hoorse:dev/session-forms-record";
const SIDEBAR_KEY = "@hoorse:dev/session-sidebar";
const FORMS_EXTERNAL_KEY = "@hoorse:dev/session-forms-external";
const LAST_ROUTE_KEY = "@hoorse:app/last-route";
const MAC = { platform: "macos" as const, width: 1280, height: 900, clock: {} };
const ANDROID = { platform: "android" as const, width: 390, height: 844, safeArea: { top: 24, bottom: 24 }, clock: {} };
/** Nine other fixture chats (past any screen retention). */
const DETOURS = [
  fixtureIds.working,
  fixtureIds.waitingRetry,
  fixtureIds.needsPermission,
  fixtureIds.readyToReview,
  fixtureIds.failed,
  fixtureIds.idle,
  fixtureIds.done,
  fixtureIds.parent,
  fixtureIds.longTimeline,
];
const row = (id: string) => `id:sidebar-session-row-${id}`;
const INPUT = "id:question-form-card >> id:question-form-input";
const records = (app: App) => JSON.parse(app.storage()[FORMS_RECORD_KEY] ?? "[]") as { form: string; action: string; answer?: unknown }[];

async function session(size: typeof ANDROID | typeof MAC): Promise<App> {
  const app = await open("./Entry.tsx", {
    ...size,
    storage: { [ROUTE_KEY]: fixtureIds.needsAnswer, [FIXTURE_KEY]: JSON.stringify({}), [SIDEBAR_KEY]: "1", [FORMS_EXTERNAL_KEY]: "1" },
  });
  await app.waitFor("id:session-screen", { timeout: 10_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  return app;
}

/** Whether the row shows inside the sidebar list's viewport (the list is virtualized). */
function rowInView(app: App, id: string): boolean {
  const list = app.layout("id:sidebar-scroll");
  const item = app.layout(row(id));
  if (!list || !item || item.hidden) return false;
  return item.y >= list.y - 0.5 && item.y + item.height <= list.y + list.height + 0.5;
}

/** Brings the row into view by scrolling the list, as a reader would. */
async function scrollRowIntoView(app: App, id: string) {
  for (let step = 0; step < 30 && !rowInView(app, id); step++) {
    const list = app.layout("id:sidebar-scroll");
    const item = app.layout(row(id));
    if (!list || !item) {
      await app.scroll("id:sidebar-scroll", 450);
    } else if (item.y >= list.y + list.height) {
      await app.scroll("id:sidebar-scroll", 300);
    } else if (item.y + item.height <= list.y) {
      await app.scroll("id:sidebar-scroll", -300);
    } else break;
    await app.wait(120);
  }
}

/**
 * Done starts collapsed, and a detour may go to one of its chats (the fixture's done chat): open the group. Only a
 * collapsed group is tapped, since a second tap would close it again.
 */
async function openDone(app: App) {
  const done = "id:sidebar-status-group-done";
  await app.waitFor(done, { timeout: 10_000 });
  if (app.accessibility(done)?.expanded === false) await app.press(done);
}

/** Leaves for another chat through the sidebar (the phone's drawer first). */
async function openChat(app: App, id: string, compact: boolean) {
  if (compact) {
    await app.press("id:header-menu-button");
    await app.wait(400);
  }
  await openDone(app);
  await scrollRowIntoView(app, id);
  await app.waitFor(row(id), { timeout: 10_000 });
  await app.press(row(id));
  await app.waitUntil(() => (app.storage()[LAST_ROUTE_KEY] ?? "").includes(`"sessionId":"${id}"`), { timeout: 10_000 });
  await app.waitFor("id:session-screen", { timeout: 10_000 });
  await app.wait(250);
}

async function journey(app: App, compact: boolean) {
  const primary = "id:question-form-card >> id:question-form-primary-action";
  // Page 1: pick an option and type the "Other" text beside it.
  await app.press("label:Redis");
  await app.type(INPUT, "and more");
  await app.waitUntil(() => app.enabled(primary));
  await app.press(primary);
  // Page 2: the second page's text, and stay there. (The tab titles carry every question's text, so
  // page waits follow the selected tab, not the text.)
  await app.waitUntil(() => app.accessibility("id:question-form-question-nav-2")?.selected === true);
  await app.type(INPUT, "second page");
  await app.waitUntil(() => app.value(INPUT) === "second page");

  for (const id of DETOURS) await openChat(app, id, compact);
  expect(app.count("id:question-form-card")).toBe(0);
  await openChat(app, fixtureIds.needsAnswer, compact);

  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  // Everything is back: the second page showing, its text in place.
  expect(app.accessibility("id:question-form-question-nav-2")?.selected).toBe(true);
  // The current question's own text (the tab titles carry every question's, page 1 included).
  expect(app.shows("id:question-form-current-question >> text:Which invalidation signals apply?")).toBe(true);
  expect(app.value(INPUT)).toBe("second page");
  // And page 1: the option still checked, the "Other" text still there.
  await app.press("id:question-form-question-nav-1");
  await app.waitUntil(() => app.accessibility("id:question-form-question-nav-1")?.selected === true);
  expect(String(app.accessibility("label:Redis")?.checked)).toBe("true");
  expect(app.value(INPUT)).toBe("and more");
  // The restored answer goes through whole: page 2, then page 3's confirmation, then Submit.
  await app.waitUntil(() => app.enabled(primary));
  await app.press(primary);
  await app.waitUntil(() => app.accessibility("id:question-form-question-nav-2")?.selected === true);
  await app.waitUntil(() => app.enabled(primary));
  await app.press(primary);
  await app.waitUntil(() => app.accessibility("id:question-form-question-nav-3")?.selected === true);
  await app.press("label:Warm the cache on deploy?");
  await app.waitUntil(() => app.enabled(primary));
  await app.press(primary);
  await app.waitUntil(() => records(app).length === 1);
  expect(records(app)[0]).toEqual({ form: "frm_fx_cache", action: "reply", answer: { q0: "redis, and more", q1: ["second page"], q2: true } });
  await app.waitFor("id:question-form-card", { state: "gone" });
}

test("desktop (1280): a half-answered question keeps its answer through nine other chats", async () => {
  using app = await session(MAC);
  await journey(app, false);
}, 120_000);

test("compact (390, android): a half-answered question keeps its answer through nine other chats", async () => {
  using app = await session(ANDROID);
  await journey(app, true);
}, 120_000);

test("settle: a form answered elsewhere drops its draft; recreated with the same id it starts clean", async () => {
  using app = await session(MAC);
  const primary = "id:question-form-card >> id:question-form-primary-action";
  // Half-answer the caching question, then leave its chat.
  await app.press("label:Redis");
  await app.type(INPUT, "and more");
  await app.waitUntil(() => app.enabled(primary));
  await app.press(primary);
  await app.waitUntil(() => app.accessibility("id:question-form-question-nav-2")?.selected === true);
  await app.type(INPUT, "second page");
  await app.waitUntil(() => app.value(INPUT) === "second page");
  await openChat(app, fixtureIds.idle, false);

  // Another client answers it (the dev entry's external control drives the fake as its reply route
  // does); coming back, the card is gone and the screen settles the draft away against the ready read.
  await app.host.send("dev.session-form-external", { action: "answer" });
  await app.wait(300);
  await openChat(app, fixtureIds.needsAnswer, false);
  await app.waitUntil(() => app.count("id:question-form-card") === 0, { timeout: 10_000 });
  await app.wait(300);

  // Re-created with the same id, it starts clean: first page, nothing checked, no text.
  await app.host.send("dev.session-form-external", { action: "recreate" });
  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  expect(app.accessibility("id:question-form-question-nav-1")?.selected).toBe(true);
  // Page 1's current question is its description (the title is the tab's).
  expect(app.shows("id:question-form-current-question >> text:Results are ~40 KB each and change every few minutes.")).toBe(true);
  expect(String(app.accessibility("label:Redis")?.checked)).toBe("false");
  expect(app.value(INPUT)).toBe("");
}, 120_000);

test("host removal: only the removed host's drafts go; the other host's draft survives, and filling an empty host list clears nothing", async () => {
  using app = await open("./FormDraftsEntry.tsx", {
    ...MAC,
    storage: { [ROUTE_KEY]: "local/" + fixtureIds.needsAnswer },
  });
  await app.waitFor("id:session-screen", { timeout: 10_000 });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10_000 });
  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  const primary = "id:question-form-card >> id:question-form-primary-action";

  // The entry seeded this draft while its host list was still empty; the list filling in cleared
  // nothing, so the card opens on it.
  expect(String(app.accessibility("label:Redis")?.checked)).toBe("true");
  expect(app.value(INPUT)).toBe("seeded draft");
  await app.clear(INPUT);
  await app.type(INPUT, "local words");
  await app.waitUntil(() => app.value(INPUT) === "local words");

  // Half-answer the buildbox host's question: an option, Other text, page 2's text, staying there.
  await openChat(app, fixtureIds.remoteA, false);
  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  await app.press("label:Alpha");
  await app.type(INPUT, "remote words");
  await app.waitUntil(() => app.enabled(primary));
  await app.press(primary);
  await app.waitUntil(() => app.accessibility("id:question-form-question-nav-2")?.selected === true);
  await app.type(INPUT, "remote page two");
  await app.waitUntil(() => app.value(INPUT) === "remote page two");

  // Remove the local host, leave the buildbox chat and come back: its draft is restored whole.
  await app.host.send("dev.form-drafts-hosts", { action: "remove", id: "local" });
  await app.wait(300);
  await openChat(app, fixtureIds.remoteB, false);
  await openChat(app, fixtureIds.remoteA, false);
  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  expect(app.accessibility("id:question-form-question-nav-2")?.selected).toBe(true);
  expect(app.shows("id:question-form-current-question >> text:Notes")).toBe(true);
  expect(app.value(INPUT)).toBe("remote page two");
  await app.press("id:question-form-question-nav-1");
  await app.waitUntil(() => app.accessibility("id:question-form-question-nav-1")?.selected === true);
  expect(String(app.accessibility("label:Alpha")?.checked)).toBe("true");
  expect(app.value(INPUT)).toBe("remote words");

  // Restore the local host: its own drafts went with the removal, so its card starts clean.
  await app.host.send("dev.form-drafts-hosts", { action: "restore", id: "local" });
  await app.wait(300);
  await openChat(app, fixtureIds.needsAnswer, false);
  await app.waitFor("id:question-form-card", { timeout: 10_000 });
  expect(app.accessibility("id:question-form-question-nav-1")?.selected).toBe(true);
  // Page 1's current question is its description (the title is the tab's).
  expect(app.shows("id:question-form-current-question >> text:Results are ~40 KB each and change every few minutes.")).toBe(true);
  expect(String(app.accessibility("label:Redis")?.checked)).toBe("false");
  expect(app.value(INPUT)).toBe("");
}, 120_000);
