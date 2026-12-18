// The OpenDesign quota in the Usage modal and Subscriptions, over the dev Entry's fixture daemon
// (Storage `@hoorse:dev/usage-opendesign`). The fixture quota: 5-hour 3,379 / 50,000 and Weekly 3,379 / 150,000.
//   nsh test src/features/usage/dev/opendesign.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 860 };
/** The dev Entry at the source test's fixed clock (2026-12-08T14:00:00Z): the countdowns are then its. */
const at = (storage: Record<string, string> = {}) => ({ ...WINDOW, storage, clock: { time: Date.parse("2026-12-08T14:00:00.000Z") } });
const MODAL = { "@hoorse:dev/usage-open": "modal" };
const QUOTA = { ...MODAL, "@hoorse:dev/usage-opendesign": "quota" };
type App = Awaited<ReturnType<typeof open>>;
const has = (app: App, scope: string, text: string) => app.shows(`${scope} >> text:${text}`);
/** The text view with that testID reads `text` (`>>` looks only inside a view). */
function reads(app: App, id: string, text: string): boolean {
  const view = app.layout(`id:${id}`);
  const match = app.layout(`text:${text}`);
  return !!view && !!match && view.x === match.x && view.y === match.y && view.width === match.width;
}

/** The time on the device's clock, whichever half of the day the formatter writes it for. */
function localClock(timestamp: number): string {
  const at = new Date(timestamp);
  const hh = String(at.getHours() % 12 || 12);
  const mm = String(at.getMinutes()).padStart(2, "0");
  return `${hh}:${mm} ${at.getHours() < 12 ? "AM" : "PM"}`;
}

test("the card shows each window's share used, its credits and its reset time in local time", async () => {
  using app = await open(ENTRY, at(QUOTA));
  await app.waitFor("id:usage-opendesign-18000-credits");
  const card = "id:usage-opendesign";
  expect(has(app, card, "OpenDesign")).toBe(true);
  expect(has(app, card, "Go")).toBe(true);
  expect(has(app, card, "go")).toBe(false);
  expect(has(app, card, "5-hour")).toBe(true);
  expect(has(app, card, "Weekly")).toBe(true);
  // 3,379 of 50,000 is 7% used; 3,379 of 150,000 is 2%.
  expect(has(app, card, "7% used")).toBe(true);
  expect(has(app, card, "2% used")).toBe(true);
  expect(reads(app, "usage-opendesign-18000-credits", "3,379 used · 46,621 left · 50,000 limit")).toBe(true);
  expect(reads(app, "usage-opendesign-604800-credits", "3,379 used · 146,621 left · 150,000 limit")).toBe(true);
  // The reset line: the countdown (to the fixed clock), then the exact time in the device's zone.
  expect(has(app, "id:usage-opendesign-18000-reset", "resets in 3h 57m")).toBe(true);
  expect(has(app, "id:usage-opendesign-18000-reset", `\u00a0·\u00a0${localClock(Date.parse("2026-12-08T17:57:39.000Z"))}`)).toBe(true);
  expect(has(app, "id:usage-opendesign-604800-reset", "resets in 6d 22h")).toBe(true);
  expect(app.shows("id:usage-opendesign-retained")).toBe(false);
  // It sits after the Claude pool (the owner's order: Claude, OpenCode, OpenDesign), in a settings
  // card (1 pt border, radius lg).
  const pool = app.layout("id:usage-claude-pool")!;
  const quota = app.layout("id:usage-opendesign")!;
  expect(quota.y).toBeGreaterThanOrEqual(pool.y + pool.height);
  // The settings card's 1 pt border, then the section's 16 padding (settingsStyles.card + padding spacing[4]).
  expect(quota.x - app.layout("id:usage-host-local")!.x).toBe(1 + 16);
});

test("a window's pin names its window, and the window's gap spaces its credits from its row", async () => {
  using app = await open(ENTRY, at(QUOTA));
  await app.waitFor("id:usage-opendesign-18000-credits");
  expect(app.accessibility("id:usage-pin-opendesign-5h")?.label?.startsWith("Pin OpenDesign 5-hour, ")).toBe(true);
  const reset = app.layout("id:usage-opendesign-18000-reset")!;
  // 9 with the window's gap-[3px]; without it the credits sit closer.
  expect(app.layout("id:usage-opendesign-18000-credits")!.y - (reset.y + reset.height)).toBe(9);
});

test("follows the Remaining preference", async () => {
  using app = await open(ENTRY, at(QUOTA));
  await app.waitFor("id:usage-opendesign-18000-credits");
  await app.press("id:usage-options-menu");
  await app.waitFor("id:usage-options-surface");
  await app.press("id:usage-display-remaining");
  await app.waitUntil(() => has(app, "id:usage-opendesign", "93% left"));
  expect(has(app, "id:usage-opendesign", "98% left")).toBe(true);
});

test("a reading the daemon marks stale shows the last-known note (2911ccf1fa)", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-opendesign": "stale" }));
  await app.waitFor("id:usage-opendesign-18000-credits");
  expect(reads(app, "usage-opendesign-retained", "Showing last known quota")).toBe(true);
});

test("Usage reads the quota again when it is reopened (3b5f8b0c12)", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-opendesign": "reopen" }));
  await app.waitFor("id:usage-opendesign-18000-credits");
  await app.press("id:usage-modal-close");
  await app.waitUntil(() => !app.shows("id:usage-modal"));
  // The daemon no longer has the account: the reopened card must not keep the figure it read before.
  await app.press("id:sidebar-usage-icon");
  await app.waitFor("id:usage-modal-body");
  await app.waitFor("id:usage-claude-account-claude_a");
  await app.waitUntil(() => !app.shows("id:usage-opendesign"));
});

test("the card reads again on mount when the strip already read the quota (a706443216)", async () => {
  // No modal at start: the strip reads the quota (the daemon's first read), then the account is gone.
  using app = await open(ENTRY, at({ "@hoorse:dev/usage-opendesign": "reopen" }));
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "2%"));
  // Opening Usage mounts the card: it refreshes the strip-read source instead of keeping its figure.
  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-modal-body");
  await app.wait(500);
  expect(app.shows("id:usage-opendesign")).toBe(false);
});
test("nothing on a host without an OpenDesign account, nor on a failed first read", async () => {
  for (const mode of ["hidden", "error"]) {
    using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-opendesign": mode }));
    await app.waitFor("id:usage-claude-account-claude_a");
    await app.wait(200);
    expect(app.shows("id:usage-opendesign")).toBe(false);
    expect(app.texts().some((text) => /OpenDesign/.test(text))).toBe(false);
  }
});

test("the strip shows a no-reading mark when the pinned OpenDesign window has no reading", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/usage-opendesign": "noreading" }));
  await app.waitFor("id:sidebar-usage");
  await app.wait(500);
  expect(has(app, "id:sidebar-usage", "\u2013%")).toBe(true);
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("OpenDesign: no usage reading");
});
