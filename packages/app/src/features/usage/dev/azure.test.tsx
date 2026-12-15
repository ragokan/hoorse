// Headless tests of the Azure costs over the ext fixture host's daemon (the fake transport's daemon answers
// `azure.costs.get.request`): the footer's last item, the Usage modal's card, a failing first read,
// a host without a usage proxy, the window pin, the 30-minute re-read on the test clock, Refresh all past the
// daemon's cache, and an outage keeping the last figure.
//   nsh test src/features/usage/dev/azure.test.tsx
import { expect, open, test, type App } from "nsh/test";

const ENTRY = "./Entry.tsx";
const PROBES = "./AzureEntry.tsx";
const STRIP = "./StripEntry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 860 };
const MODAL = { "@hoorse:dev/usage-open": "modal" };
const REPORTS = { "@hoorse:dev/usage-azure": "reports" };
const NO_PROXY = { "@hoorse:dev/usage-azure": "none" };
const PIN = (windowId: string) => ({ "@hoorse:app/device-settings": JSON.stringify({ usage: { pins: [{ sourceId: "azure", windowId }] } }) });
const REFRESH_MS = 30 * 60_000;

const has = (app: App, scope: string, text: string) => app.shows(`${scope} >> text:${text}`);
const reads = (app: App) => Number(app.texts().find((text) => text.startsWith("reads:"))?.slice(6) ?? "-1");
/** StripEntry's read list: the windows the daemon was asked for, in order. */
const readWindows = (app: App): string[] =>
  (app.texts().find((text) => text.startsWith("reads:"))?.slice(6) ?? "").split(",").filter((window) => window !== "");
const saved = (app: App) => JSON.parse(app.storage()["@hoorse:app/device-settings"] ?? "{}").usage;

test("a failing first read hides the item and the card, quietly", async () => {
  const modal = await open(ENTRY, { ...WINDOW, storage: { ...MODAL, "@hoorse:dev/usage-azure": "down" } });
  await modal.waitFor("id:usage-claude-account-claude_a");
  await modal.wait(300);
  expect(modal.shows("id:usage-azure-costs")).toBe(false);
  expect(modal.texts().some((text) => /azure/i.test(text))).toBe(false);
  modal.dispose();
  const bar = await open(PROBES, { ...WINDOW, storage: { "@hoorse:dev/azure-daemon": "down" } });
  await bar.waitFor("id:reads");
  await bar.wait(300);
  expect(bar.shows("id:sidebar-azure-costs")).toBe(false);
  expect(bar.shows("id:sidebar-usage >> text:$210")).toBe(false);
  // The probe's phase line shows the failed reads; no Azure figure or error UI appears.
  expect(bar.texts()).toContain("error,error,error");
  expect(bar.texts().some((text) => /azure|unable/i.test(text))).toBe(false);
  bar.dispose();
});

test("a host without a usage proxy (null) hides the item and the card too", async () => {
  const modal = await open(ENTRY, { ...WINDOW, storage: { ...MODAL, ...NO_PROXY } });
  await modal.waitFor("id:usage-claude-account-claude_a");
  await modal.wait(300);
  expect(modal.shows("id:usage-azure-costs")).toBe(false);
  modal.dispose();
  const bar = await open(PROBES, { ...WINDOW, storage: { "@hoorse:dev/azure-daemon": "none" } });
  await bar.waitFor("id:reads");
  await bar.waitUntil(() => reads(bar) >= 3);
  expect(bar.shows("id:sidebar-azure-costs")).toBe(false);
  expect(bar.shows("id:sidebar-usage >> text:$210")).toBe(false);
  bar.dispose();
});

test("the strip's last source is Azure: the muted mark and the pinned window's dollars; pressing it opens Usage", async () => {
  const app = await open(PROBES, { ...WINDOW, storage: { "@hoorse:dev/azure-daemon": "reports" } });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$210"));
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("Azure: about $210 over 7d");
  // Claude and Azure share the pin's one 18 pt line, in 8 of padding and the 1 pt ring: 36 pt for two sources as for one.
  expect(app.layout("id:sidebar-usage")!.height).toBe(36);
  const amount = app.layout("id:sidebar-usage >> text:$210")!;
  expect(amount.height).toBe(18);
  // Azure shows only once: no separate footer item any more.
  expect(app.shows("id:sidebar-azure-costs")).toBe(false);
  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-modal");
  app.dispose();
});

test("the card lists the three windows with their estimate and marks the pinned one; pinning moves the footer", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { ...MODAL, ...REPORTS } });
  await app.waitFor("id:usage-azure-costs");
  /** A text on screen lies inside the card (a comma in a selector separates, so texts are matched whole). */
  const inCard = (text: string) => {
    const card = app.layout("id:usage-azure-costs")!;
    if (!app.texts().includes(text)) return false;
    const at = app.layout(`text:${text.replaceAll(",", "\\,")}`) ?? app.layout(`text:${text}`);
    return !!at && at.x >= card.x && at.y >= card.y && at.y <= card.y + card.height;
  };
  expect(inCard("Azure")).toBe(true);
  expect(inCard("Estimated cost")).toBe(true);
  expect(inCard("$49.59")).toBe(true);
  expect(inCard("$210.13")).toBe(true);
  expect(inCard("—")).toBe(true);
  expect(app.layout("id:usage-azure-costs-24h-value")).toBeDefined();
  expect(app.layout("id:usage-azure-costs-7d-value")).toBeDefined();
  expect(app.layout("id:usage-azure-costs-30d-value")).toBeDefined();
  expect(inCard("No reading")).toBe(true); // a window without a report
  expect(inCard("979 requests, 17 errors")).toBe(true);
  expect(app.texts().includes("1,955 requests")).toBe(true);
  // One pinned row in the card (the Claude rows have their own pinned glyphs).
  const pinnedInCard = () => ["24h", "7d", "30d"].filter((window) => app.shows(`id:usage-azure-costs-${window} >> id:usage-pin-glyph-pinned`)).length;
  expect(pinnedInCard()).toBe(1);
  expect(app.accessibility("id:usage-azure-costs-7d")?.selected).toBe(true);
  // The card sits last (the owner's order: Claude, OpenCode, OpenDesign, Azure; OpenCode and OpenDesign are hidden in
  // this fixture), 12 under the Claude pool's last card (the gap).
  const claude = app.layout("id:usage-claude-account-claude_b")!;
  const card = app.layout("id:usage-azure-costs")!;
  expect(Math.abs(card.y - (claude.y + claude.height) - 12)).toBeLessThanOrEqual(1);
  await app.press("id:usage-azure-costs-24h");
  await app.waitUntil(() => app.accessibility("id:usage-azure-costs-24h")?.selected === true);
  expect(pinnedInCard()).toBe(1);
  expect(app.accessibility("id:usage-azure-costs-7d")?.selected).toBe(false);
  expect(saved(app).pins).toEqual([{ sourceId: "azure", windowId: "24h" }]);
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$50"));
  app.dispose();
});

test("the cards run Claude, OpenCode, OpenDesign, Azure, by their on-screen order", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { ...MODAL, ...REPORTS, "@hoorse:dev/usage-opendesign": "quota", "@hoorse:dev/usage-opencode": "go" } });
  await app.waitFor("id:usage-azure-costs");
  await app.waitFor("id:usage-opendesign");
  await app.waitFor("id:usage-opencode");
  const ys = ["usage-claude-account-claude_b", "usage-opencode", "usage-opendesign", "usage-azure-costs"].map(
    (id) => app.layout(`id:${id}`)?.y ?? -1,
  );
  expect(ys.every((y, index) => index === 0 || y > ys[index - 1]!)).toBe(true);
  app.dispose();
});

test("a saved Azure pin is read back at start", async () => {
  const app = await open(PROBES, { ...WINDOW, storage: { "@hoorse:dev/azure-daemon": "reports", ...PIN("7d") } });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$210"));
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("Azure: about $210 over 7d");
  app.dispose();
});

test("the costs are read again after 30 minutes on the clock, not before", async () => {
  const app = await open(PROBES, {
    ...WINDOW,
    storage: { "@hoorse:dev/azure-daemon": "reports" },
    clock: { time: new Date("2026-12-08T13:00:00Z") },
  });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$210"));
  expect(reads(app)).toBe(3);
  await app.clock!.fastForward(REFRESH_MS - 60_000);
  expect(reads(app)).toBe(3);
  await app.clock!.fastForward(60_000 + 1_000);
  await app.waitUntil(() => reads(app) === 6, { timeout: 5_000 });
  app.dispose();
});

test("Refresh all reads the costs again past the daemon's cache", async () => {
  const app = await open(PROBES, {
    ...WINDOW,
    storage: { "@hoorse:dev/azure-daemon": "reports", "@hoorse:dev/usage-open": "modal" },
    clock: { time: new Date("2026-12-08T13:00:00Z") },
  });
  // AzureEntry doesn't open the modal from storage; open it from the strip.
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$210"));
  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-azure-costs");
  expect(reads(app)).toBe(3);
  await app.press("id:usage-refresh-all");
  await app.waitUntil(() => reads(app) === 6, { timeout: 5_000 });
  app.dispose();
});

test("an outage keeps the last figure in the footer", async () => {
  const app = await open(PROBES, {
    ...WINDOW,
    storage: { "@hoorse:dev/azure-daemon": "reports" },
    clock: { time: new Date("2026-12-08T13:00:00Z") },
  });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$210"));
  // The daemon goes down (every read fails): the figure stays.
  await app.press("id:daemon-down");
  await app.clock!.fastForward(REFRESH_MS + 1_000);
  await app.waitUntil(() => reads(app) >= 6, { timeout: 5_000 });
  await app.wait(300);
  expect(has(app, "id:sidebar-usage", "$210")).toBe(true);
  app.dispose();
});

test("the strip reads only the pinned Azure window", async () => {
  const app = await open(STRIP, { ...WINDOW, storage: { "@hoorse:dev/azure-daemon": "reports" } });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$210"));
  await app.wait(300);
  expect(readWindows(app)).toEqual(["7d"]);
  app.dispose();
});

test("pinning 24h switches the strip to the 24h source and its figure", async () => {
  const app = await open(STRIP, { ...WINDOW, storage: { "@hoorse:dev/azure-daemon": "reports" } });
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$210"));
  await app.press("id:pin-azure-24h");
  await app.waitUntil(() => has(app, "id:sidebar-usage", "$50"));
  await app.wait(300);
  expect(readWindows(app)).toEqual(["7d", "24h"]);
  app.dispose();
});
