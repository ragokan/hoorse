// Headless tests of the session hover card (components/SessionHoverCard.tsx): what it shows (branch diff
// totals included), copying the folder, closing when the pointer leaves, and staying shut while the row's menu is open.
//   nsh test src/features/sidebar/dev/hovercard.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const CARD = "id:workspace-hover-card";

test("hovering a row opens its card: title, host, branch and folder", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  expect(app.shows(CARD)).toBe(false);
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  expect(app.accessibility(CARD)?.role).toBe("menu");
  expect(app.accessibility(CARD)?.label).toBe("Session details");
  const text = (id: string) => app.accessibility(`id:${id}`)?.name;
  expect(text("hover-card-workspace-name")).toBe("Explain the event bus");
  expect(text("hover-card-workspace-host")).toBe("studio");
  // The folder with the home directory as ~; the branch arrives once the card asked for it.
  expect(text("hover-card-workspace-cwd")).toBe("~/code/aurora");
  await app.waitUntil(() => text("hover-card-workspace-branch") === "main");
  // The card sits to the right of the row, flush with its top, 4 pt off.
  const rowBox = app.layout("id:sidebar-session-row-ses_fx_idle")!;
  const card = app.layout(CARD)!;
  expect(card.x).toBeGreaterThan(rowBox.x + rowBox.width);
});

test("the card's branch follows vcs.branch.updated, with nothing else prompting a re-read", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  const text = (id: string) => app.accessibility(`id:${id}`)?.name;
  await app.waitUntil(() => text("hover-card-workspace-branch") === "main");
  // A checkout the daemon has not announced is not read: the label keeps its five fresh seconds.
  await app.host.send("dev.sidebar.branch", { directory: "/Users/demo/code/aurora", branch: "quiet", event: false });
  await app.wait(300);
  expect(text("hover-card-workspace-branch")).toBe("main");
  // vcs.branch.updated invalidates the folder: the open card re-reads at once.
  await app.host.send("dev.sidebar.branch", { directory: "/Users/demo/code/aurora", branch: "feature/jitter" });
  await app.waitUntil(() => text("hover-card-workspace-branch") === "feature/jitter");
});

test("pressing the folder copies its full path", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor("label:Copy path");
  await app.press("label:Copy path");
  await app.waitUntil(() => app.clipboard() === "/Users/demo/code/aurora");
});

test("the card is 260 pt wide with its border, 4 pt off the row: 258 inside, as NSH's HoverCard drew it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  await app.waitUntil(() => app.accessibility("id:hover-card-workspace-branch")?.name === "main");
  await app.wait(300);
  const row = app.layout("id:sidebar-session-row-ses_fx_idle")!;
  const card = app.layout(CARD)!;
  // The card's own view is inside its 1 pt border: 2 pt less than the 260 of the card, and 5 off the row (4 and the border).
  expect(card.width).toBe(258);
  expect(card.x).toBe(row.x + row.width + 5);
});

test("the card closes once the pointer leaves the row", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  await app.hover("id:sidebar-history");
  await app.waitUntil(() => !app.shows(CARD));
});

test("moving onto another row replaces its card at once: one card at a time (openCardCloseByLayer)", async () => {
  // A manual clock: the first card's 100 ms close grace and 80 ms fade run only as the test moves time, so a
  // card left beside the new one is seen (the system clock's steps wait them out).
  using app = await open(ENTRY, { ...WINDOW, clock: {} });
  const IDLE = "Explain the event bus";
  const REVIEW = "Fix flaky timezone test in scheduler";
  // The row shows its title too: the card's title makes it two.
  const cardTitled = (title: string) => app.count(`text:${title}`) >= 2;
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  expect(cardTitled(IDLE)).toBe(true);
  await app.hover("id:sidebar-session-row-ses_fx_review");
  // The first card went in the same step, with no close grace and no fade: the two never stack.
  expect(cardTitled(REVIEW)).toBe(true);
  expect(cardTitled(IDLE)).toBe(false);
  expect(app.count(CARD)).toBe(1);
  await app.wait(300);
  expect(app.count(CARD)).toBe(1);
  expect(cardTitled(REVIEW)).toBe(true);
  // Back onto the first row, its card comes back in place of the second.
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  expect(cardTitled(IDLE)).toBe(true);
  expect(cardTitled(REVIEW)).toBe(false);
  expect(app.count(CARD)).toBe(1);
  // A card the pointer left for no other row still stays for the close grace, then goes.
  await app.hover("id:sidebar-history");
  expect(app.count(CARD)).toBe(1);
  await app.waitUntil(() => !app.shows(CARD));
});

test("the card stays shut while the row's context menu is open", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  await app.rightClick("id:sidebar-session-row-ses_fx_idle");
  await app.waitUntil(() => !app.shows(CARD));
  await app.wait(200);
  expect(app.shows(CARD)).toBe(false);
});
// NSH reports a secondary click outside a shown overlay that watches presses as a dismissal: it closes the overlay,
// opens no menu, and the click is spent (nsh-core input.rs `ContextMenuTarget::Dismiss`). The card was such an
// overlay, so on a real macOS window the first right click on a row whose card was up (the pointer rests on a row
// before it clicks it) only closed the card, and the second one opened the menu. The platform decides "outside"
// from the hit path alone, which for a dismissal is just the root view, so the card's own row counts as outside.
// The headless secondary click does not move the pointer: one on another row models a click outside the card's
// anchor, which the dismissal swallowed the same way.
test("a card that is up does not swallow a right click: the row's menu opens on the first one", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  await app.rightClick("id:sidebar-session-row-ses_fx_review");
  await app.waitFor("text:Copy session ID");
});

test("Escape closes the card, and it stays while the pointer is on it", async () => {
  using app = await open(ENTRY, WINDOW);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.waitFor(CARD);
  // On the card the pointer has left the row for longer than the close grace: it stays.
  await app.hover(CARD);
  await app.wait(400);
  expect(app.shows(CARD)).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows(CARD));
});

test("the compact layout has no card (the row is returned directly); wide again, it does", async () => {
  using app = await open(ENTRY, { ...WINDOW, width: 560 });
  // A compact cold launch into the composer opens the drawer.
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitUntil(() => app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity === 1);
  await app.waitFor("id:sidebar-session-row-ses_fx_idle");
  await app.wait(300); // Let the drawer finish sliding before moving the pointer onto the row.
  await app.hover("id:sidebar-session-row-ses_fx_idle");
  await app.wait(800);
  expect(app.shows(CARD)).toBe(false);
  await app.setViewport(1200, 800);
  await app.waitFor("id:sidebar-session-row-ses_fx_review");
  await app.hover("id:sidebar-session-row-ses_fx_review");
  await app.waitFor(CARD);
});

test("the card shows the folder's branch diff totals; a refused diff hides them, and they return once the host answers", async () => {
  const app = await open(ENTRY, { ...WINDOW, clock: {} });
  const DIFF = "id:sidebar-workspace-diff";
  const ROW = "id:sidebar-session-row-ses_fx_idle";
  const reopen = async () => {
    await app.hover("id:sidebar-session-row-ses_fx_question");
    await app.waitUntil(() => !app.shows(CARD) || app.accessibility("id:hover-card-workspace-name")?.name !== "Explain the event bus");
    // Past the 5 s the totals stay fresh, so this open reads them again.
    await app.clock!.runFor(5_001);
    await app.hover(ROW);
    await app.waitUntil(() => app.accessibility("id:hover-card-workspace-name")?.name === "Explain the event bus");
  };
  await app.waitFor(ROW);
  await app.hover(ROW);
  await app.waitFor(CARD);
  // The fixture's repository: backoff.ts +2 −1 and a new jitter test +5.
  await app.waitFor(DIFF);
  expect(app.accessibility(DIFF)?.name).toBe("+7 −1");
  // OpenCode's VCS provider fails for the folder ("No merge base", a 503): the card still opens, without totals.
  await app.host.send("dev.sidebar.diff-refusal", { directory: "/Users/demo/code/aurora", message: "No merge base available for origin/master" });
  await reopen();
  await app.waitUntil(() => !app.shows(DIFF));
  expect(app.accessibility("id:hover-card-workspace-host")?.name).toBe("studio");
  // The host answers again: the next open past the 5 s shows the totals.
  await app.host.send("dev.sidebar.diff-refusal", { directory: "/Users/demo/code/aurora" });
  await reopen();
  await app.waitFor(DIFF);
  expect(app.accessibility(DIFF)?.name).toBe("+7 −1");
});
