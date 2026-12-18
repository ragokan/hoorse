// Headless tests of the Sessions board over the fake Board source and its sessions fixture (dev/fixture-items.ts).
//   nsh test src/features/board/sessions-board/dev/sessions.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { BOARD_OUTDATED } from "../../api";

const ENTRY = "../../dev/Entry.tsx";
const WIDE = { clock: {}, platform: "macos" as const, width: 1440, height: 900 };
const ROUTE = { "@hoorse:app/last-route": JSON.stringify({ kind: "board", view: "sessions" }) };
const AURORA = "northwind/aurora";

const reads = (app: App) => Number(app.storage()["@hoorse:dev/board-items-reads"] ?? "0");
const card = (id: string) => `id:sessions-card-${id}`;
const inColumn = (app: App, column: string, id: string) => {
  const box = app.layout(`id:sessions-column-${column}`);
  const at = app.layout(card(id));
  return Boolean(box && at && at.x >= box.x && at.x + at.width <= box.x + box.width + 1);
};

async function openSessions(options: object = {}, window: object = WIDE, prefs?: object) {
  const storage: Record<string, string> = { ...ROUTE, "@hoorse:dev/board": JSON.stringify({ sessionsBoard: true, ...options }) };
  if (prefs) storage["@hoorse:board"] = JSON.stringify(prefs);
  const app = await open(ENTRY, { ...window, storage });
  await app.waitFor("id:board-sessions", { timeout: 10000 });
  return app;
}

test("a search that leaves no session says Nothing matches, not that none links anything; Clear filters brings the cards back", async () => {
  const app = await openSessions();
  await app.waitFor(card("ses_fx_sb_675"));
  await app.press("id:board-search-button");
  await app.type("id:board-search-input", "no such session");
  await app.clock!.fastForward(300);
  await app.waitFor("id:board-nothing-matches");
  expect(app.shows("id:sessions-empty")).toBe(false);
  await app.press("id:board-clear-filters");
  await app.waitFor(card("ses_fx_sb_675"));
  app.dispose();
});

test("the columns place each session by where its linked work stands, in the mockup's order", async () => {
  const app = await openSessions();
  await app.waitFor(card("ses_fx_sb_675"));
  await app.waitUntil(() => inColumn(app, "merged", "ses_fx_sb_675"));
  const xs = ["working", "needs", "waiting", "merged"].map((column) => app.layout(`id:sessions-column-${column}`)!.x);
  expect(xs).toEqual([...xs].sort((a, b) => a - b));
  expect(app.shows("id:sessions-column-unlinked")).toBe(false);
  expect(inColumn(app, "working", "ses_fx_working")).toBe(true);
  expect(inColumn(app, "needs", "ses_fx_board_691")).toBe(true);
  expect(inColumn(app, "waiting", "ses_fx_sb_harbor")).toBe(true);
  expect(inColumn(app, "waiting", "ses_fx_sb_701")).toBe(true);
  for (const id of ["ses_fx_sb_675", "ses_fx_sb_673", "ses_fx_sb_663"]) expect(inColumn(app, "merged", id)).toBe(true);
  const texts = app.texts();
  // A bare #701 in an aurora title resolves through the folder's one repository and reads its state.
  expect(texts).toContain("Approved · waiting to merge");
  expect(texts).toContain("From the title");
  expect(texts).toContain("Merged, archive?");
  expect(texts).toContain("+1 more");
  app.dispose();
});

test("Mark done resolves the session's open needs, and the session leaves Needs you", async () => {
  const app = await openSessions();
  await app.waitFor("id:sessions-done-ses_fx_board_691");
  await app.press("id:sessions-done-ses_fx_board_691");
  await app.waitUntil(() => inColumn(app, "waiting", "ses_fx_board_691"));
  expect(app.shows("id:sessions-need-ses_fx_board_691")).toBe(false);
  app.dispose();
});

test("Archive takes a merged session off the board, and Undo brings it back", async () => {
  const app = await openSessions();
  await app.waitFor("id:sessions-archive-ses_fx_sb_663");
  await app.press("id:sessions-archive-ses_fx_sb_663");
  await app.waitUntil(() => !app.shows(card("ses_fx_sb_663")));
  await app.waitFor("id:toast-action");
  await app.press("id:toast-action");
  await app.waitFor(card("ses_fx_sb_663"));
  app.dispose();
});

test("Archive all asks once, then archives every merged session", async () => {
  const app = await openSessions();
  await app.waitUntil(() => app.shows("id:sessions-archive-all") && inColumn(app, "merged", "ses_fx_sb_663"));
  await app.press("id:sessions-archive-all");
  await app.waitFor("id:confirm-dialog");
  expect(app.texts()).toContain("Archive 3 sessions?");
  await app.press("id:confirm-dialog >> role:button[Archive]");
  await app.waitUntil(() => !app.shows(card("ses_fx_sb_675")) && !app.shows(card("ses_fx_sb_673")) && !app.shows(card("ses_fx_sb_663")));
  expect(app.shows("id:sessions-archive-all")).toBe(false);
  app.dispose();
});

test("Link… searches the session's folder and links the pick in its Work card", async () => {
  const app = await openSessions();
  await app.waitFor("id:sessions-link-button-ses_fx_working");
  await app.press("id:sessions-link-button-ses_fx_working");
  await app.waitFor("id:sessions-link-search");
  // With no query: My work's items.
  await app.waitFor(`id:sessions-link-option-${AURORA}#387`);
  await app.type("id:sessions-link-search", "redirect");
  await app.clock!.fastForward(300);
  await app.waitFor(`id:sessions-link-option-${AURORA}#387`);
  expect(app.shows(`id:sessions-link-option-${AURORA}#702`)).toBe(false);
  await app.press(`id:sessions-link-option-${AURORA}#387`);
  await app.waitFor(`id:sessions-link-ses_fx_working-${AURORA}#387`);
  app.dispose();
});

test("a title ref's Link makes it a Work link: From the title goes", async () => {
  const app = await openSessions();
  const id = `id:sessions-title-link-ses_fx_sb_673-${AURORA}#673`;
  await app.waitFor(id);
  await app.waitUntil(() => app.accessibility(id)?.disabled !== true);
  await app.press(id);
  await app.waitUntil(() => !app.shows(id));
  await app.waitFor(`id:sessions-link-ses_fx_sb_673-${AURORA}#673`);
  app.dispose();
});

test("Show unlinked adds Not linked with the idle sessions that link nothing, and is remembered", async () => {
  const app = await openSessions();
  await app.waitFor("id:sessions-column-working");
  expect(app.shows("id:sessions-column-unlinked")).toBe(false);
  await app.press("id:sessions-show-unlinked");
  await app.waitFor("id:sessions-column-unlinked");
  await app.waitUntil(() => inColumn(app, "unlinked", "ses_fx_idle"));
  await app.waitUntil(() => (app.storage()["@hoorse:board"] ?? "").includes('"showUnlinked":true'));
  app.dispose();
});

test("the folder filter shows one folder's sessions", async () => {
  const app = await openSessions();
  await app.waitFor(card("ses_fx_sb_harbor"));
  await app.press("id:sessions-folder-trigger");
  await app.press("role:option[harbor-api]");
  await app.waitUntil(() => !app.shows(card("ses_fx_sb_675")));
  expect(app.shows(card("ses_fx_sb_harbor"))).toBe(true);
  expect(app.shows(card("ses_fx_board_691"))).toBe(false);
  app.dispose();
});

test("board.items reads once on open, every 60 s while the view shows, and not while My work shows", async () => {
  const app = await openSessions();
  await app.waitUntil(() => reads(app) >= 1);
  await app.wait(100);
  const opened = reads(app);
  await app.clock!.fastForward(61_000);
  await app.waitUntil(() => reads(app) > opened);
  await app.press("id:board-view-mine");
  await app.waitFor("id:board-mine");
  const hidden = reads(app);
  await app.clock!.fastForward(61_000);
  await app.clock!.fastForward(61_000);
  await app.wait(100);
  expect(reads(app)).toBe(hidden);
  app.dispose();
});

test("an older host: the sessions still place, with the update line and no link states", async () => {
  const app = await openSessions({ outdated: true });
  await app.waitFor("id:sessions-note");
  expect(app.texts()).toContain(BOARD_OUTDATED);
  await app.waitUntil(() => inColumn(app, "working", "ses_fx_working"));
  // No states: a linked idle session waits rather than reading as merged.
  await app.waitUntil(() => inColumn(app, "waiting", "ses_fx_sb_675"));
  app.dispose();
});

test("the phone: column chips over one list, and Archive all ends the Merged list", async () => {
  const app = await openSessions({}, { clock: {}, platform: "ios" as const, width: 390, height: 844 });
  await app.waitFor("id:sessions-chips");
  await app.waitFor("id:sessions-chip-merged");
  await app.press("id:sessions-chip-merged");
  await app.waitFor(card("ses_fx_sb_675"));
  await app.waitFor("id:sessions-archive-all");
  expect(app.layout("id:sessions-archive-all")!.height).toBeGreaterThanOrEqual(44);
  expect(app.shows(card("ses_fx_board_691"))).toBe(false);
  app.dispose();
});

test("with the host's owners set, a session whose links are all of another owner leaves the board", async () => {
  const app = await openSessions();
  await app.waitUntil(() => inColumn(app, "waiting", "ses_fx_sb_site"));
  app.dispose();
  const limited = await openSessions({ owners: ["northwind"] });
  await limited.waitUntil(() => inColumn(limited, "merged", "ses_fx_sb_675"));
  await limited.wait(200);
  expect(limited.shows(card("ses_fx_sb_site"))).toBe(false);
  limited.dispose();
});
