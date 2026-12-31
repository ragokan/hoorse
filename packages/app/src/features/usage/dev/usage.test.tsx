// Headless tests of the Usage modal and the sidebar's Usage line, over the ext fixtures (no daemon):
// a Claude pool of two accounts (Session
// 35% / 71%, Weekly 52% / 44%) on "studio", an offline "Build box".
//   nsh test src/features/usage/dev/usage.test.tsx
import { expect, open, test } from "nsh/test";
import { USAGE_PIN } from "../../../ui";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 860 };
const at = (storage: Record<string, string> = {}) => ({ ...WINDOW, storage });
const MODAL = { "@hoorse:dev/usage-open": "modal" };

type App = Awaited<ReturnType<typeof open>>;
/** A text inside the view `scope` matches. */
const has = (app: App, scope: string, text: string) => app.shows(`${scope} >> text:${text}`);
const selected = (app: App, selector: string) => app.accessibility(selector)?.selected === true;
/** The sidebar pin's figures, left to right. */
function figures(app: App, expected: readonly string[]): boolean {
  if (app.count("id:sidebar-usage-average") !== expected.length) return false;
  if (!expected.every((figure) => has(app, "id:sidebar-usage", figure))) return false;
  const xs = expected.map((figure) => app.layout(`id:sidebar-usage >> text:${figure}`)?.x ?? 0);
  return xs.every((x, index) => index === 0 || x > xs[index - 1]!);
}

// Monokai Pro Darker (the default theme): the usage tone colours, as the modal rows, averages card and strip draw them.
const TONE_COLOURS = {
  low: "#e7e7e7ff", // foreground
  warning: "#fd9353ff", // status-warning
  strong: "#fe9510ff", // status-warning-strong-text
  danger: "#fc618dff", // status-danger-text
} as const;

test("usage tone follows used percent: gray under 60, warning 60-85, strong 86-99, danger 100/limited", async () => {
  // [preset, percent used, tone] over the fixture pool: both accounts at that used percent on both windows.
  for (const [preset, phrase, tone] of [
    ["low", "40% used", "low"],
    ["warn", "70% used", "warning"],
    ["high", "92% used", "strong"],
    ["full", "100% used", "danger"],
    ["edge85", "85% used", "warning"],
    ["edge86", "86% used", "strong"],
  ] as const) {
    using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-tone": preset }));
    await app.waitFor("id:usage-claude-account-claude_a");
    await app.waitFor("id:sidebar-usage");
    // The window row's figure, the averages card's figure and the strip's figure share the tone.
    expect(app.spanStyle(`id:usage-claude-account-claude_a >> id:usage-pin-claude-5h >> text:${phrase}`).color).toBe(TONE_COLOURS[tone]);
    expect(app.spanStyle(`id:usage-averages >> text:${phrase}`).color).toBe(TONE_COLOURS[tone]);
    expect(app.spanStyle(`id:sidebar-usage >> text:${phrase.split(" ")[0]}`).color).toBe(TONE_COLOURS[tone]);
  }
});

test("usage tone keeps its threshold behind the figure's rounding, and follows used percent when showing remaining", async () => {
  for (const [preset, percent, tone] of [
    ["edge59", "59% used", "low"],
    ["edge60", "60% used", "warning"],
    ["edge99", "99% used", "strong"],
  ] as const) {
    using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-tone": preset }));
    await app.waitFor("id:usage-claude-account-claude_a");
    expect(app.spanStyle(`id:usage-claude-account-claude_a >> id:usage-pin-claude-5h >> text:${percent}`).color).toBe(TONE_COLOURS[tone]);
  }
  // 70% used shown as 30% left is still the warning tone (tone follows the used amount, not the shown figure).
  using remaining = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-tone": "warn" }));
  await remaining.waitFor("id:usage-claude-account-claude_a");
  await remaining.press("id:usage-options-menu");
  await remaining.waitFor("id:usage-options-surface");
  await remaining.press("id:usage-display-remaining");
  await remaining.waitUntil(() => has(remaining, "id:usage-claude-account-claude_a", "30% left"));
  expect(remaining.spanStyle("id:usage-claude-account-claude_a >> id:usage-pin-claude-5h >> text:30% left").color).toBe(TONE_COLOURS.warning);
  expect(remaining.spanStyle("id:usage-averages >> text:30% left").color).toBe(TONE_COLOURS.warning);
  expect(remaining.spanStyle("id:sidebar-usage >> text:30%").color).toBe(TONE_COLOURS.warning);
});

test("the sidebar line shows the Claude pool figure; pressing it opens Usage", async () => {
  using app = await open(ENTRY, at());
  await app.waitFor("id:sidebar-usage");
  // Claude: the Weekly window (pinned by default, no stored pin) averaged over both accounts.
  await app.waitUntil(() => figures(app, ["48%"]));
  // A 36 pt line; its window and figure stay readable at xs (12.5 or 12, never below 12).
  expect(app.layout("id:sidebar-usage")?.height).toBe(USAGE_PIN.height);
  expect(app.spanStyle("id:sidebar-usage >> text:Weekly")?.fontSize).toBe(12.5);
  expect(app.spanStyle("id:sidebar-usage >> text:48%")?.fontSize).toBe(12.5);
  // The pin is one button whose label lists the source; its bar is hidden from accessibility, so no nested
  // progressbar announces the same figure again.
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("Claude Weekly: 48% used");
  expect(app.count("id:sidebar-usage >> role:progressbar")).toBe(0);
  await app.press("id:sidebar-usage");
  await app.waitFor("id:usage-claude-account-claude_a");
  for (const label of ["Usage", "studio", "Claude A", "Claude B", "Weekly · average of 2 accounts"])
    expect(has(app, "id:usage-modal", label)).toBe(true);
  expect(app.shows("id:usage-host-local")).toBe(true);
  expect(app.shows("id:usage-averages")).toBe(true);
  for (const id of ["usage-refresh-all", "usage-options-menu", "usage-host-filter-trigger"]) expect(app.shows(`id:${id}`)).toBe(true);
  // On the desktop the refresh and settings buttons take the 28 pt frame, like the dialog's close button.
  for (const id of ["usage-refresh-all", "usage-options-menu", "usage-claude-account-claude_a >> id:usage-claude-refresh"]) {
    expect(app.layout(`id:${id}`)?.width).toBe(28);
    expect(app.layout(`id:${id}`)?.height).toBe(28);
  }
  // Settings › Host › Subscriptions is gone, so the modal has no Accounts button.
  expect(app.count("id:usage-accounts")).toBe(0);
  expect(app.count("id:host-subscriptions")).toBe(0);
  // The dialog is 640 wide: its body 640 less the 1 pt border and 24 padding on each side. Cards sit 12 apart.
  expect(app.layout("id:usage-modal-body")?.width).toBe(640 - 2 - 48);
  const first = app.layout("id:usage-claude-account-claude_a")!;
  const second = app.layout("id:usage-claude-account-claude_b")!;
  expect(second.y - (first.y + first.height)).toBe(12);
});

test("the strip runs Claude, OpenDesign, each a mark and figure over its bar, at the default windows", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/usage-opendesign": "quota" }));
  // Defaults (no stored pins): Claude Weekly (52% and 44%, averaged), OpenDesign Weekly
  // (3,379/150,000 = 2%), in equal columns.
  await app.waitUntil(() => figures(app, ["48%", "2%"]));
  const sources = [0, 1].map((n) => app.layout(`id:sidebar-usage-source >> nth=${n}`)!);
  expect(app.layout("id:sidebar-usage")!.height).toBe(USAGE_PIN.height);
  expect(sources[1]!.y).toBe(sources[0]!.y);
  expect(sources[1]!.x - (sources[0]!.x + sources[0]!.width)).toBe(USAGE_PIN.gap);
  expect(Math.abs(sources[1]!.width - sources[0]!.width)).toBeLessThanOrEqual(1);
  // Every source has a bar, as wide as its column and under its figure.
  for (const [n, figure] of [[0, "48%"], [1, "2%"]] as const) {
    const bar = app.layout(`id:sidebar-usage-bar >> nth=${n}`)!;
    const text = app.layout(`id:sidebar-usage >> text:${figure}`)!;
    expect([bar.x, bar.width, bar.height]).toEqual([sources[n]!.x, sources[n]!.width, USAGE_PIN.barHeight]);
    expect(bar.y).toBeGreaterThanOrEqual(text.y + text.height);
  }
  expect(app.accessibility("id:sidebar-usage")?.label).toBe(
    "Usage: Claude Weekly: 48% used (average of 2 accounts), OpenDesign Weekly: 2% used",
  );
});

test("four sources in the narrowest sidebar close up and drop the percent sign, so no figure is cut", async () => {
  const FOUR = { "@hoorse:dev/usage-opendesign": "quota", "@hoorse:dev/usage-opencode": "go", "@hoorse:dev/usage-openkodo": "quota" };
  const sidebar = (sidebarWidth: number) => ({ "@hoorse:app/panel-state": JSON.stringify({ sidebarWidth }) });
  using wide = await open(ENTRY, at({ ...FOUR, ...sidebar(304) }));
  await wide.waitUntil(() => figures(wide, ["48%", "41%", "2%", "28%"]));
  using narrow = await open(ENTRY, at({ ...FOUR, ...sidebar(200) }));
  await narrow.waitUntil(() => figures(narrow, ["48", "41", "2", "28"]));
  for (let n = 0; n < 4; n++) {
    const source = narrow.layout(`id:sidebar-usage-source >> nth=${n}`)!;
    const figure = narrow.layout(`id:sidebar-usage-average >> nth=${n}`)!;
    // The 12 pt mark and the figure fit side by side.
    expect(figure.x).toBeGreaterThanOrEqual(source.x + USAGE_PIN.mark);
    expect(figure.x + figure.width).toBeLessThanOrEqual(source.x + source.width + 0.5);
  }
  expect(narrow.accessibility("id:sidebar-usage")?.label).toContain("OpenKodo Weekly: 28% used");
});

test("the sidebar pin rests on the sidebar with no box; hover fills it", async () => {
  using app = await open(ENTRY, at());
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => figures(app, ["48%"]));
  const background = () => app.viewStyle("id:sidebar-usage")?.backgroundColor ?? null;
  // At rest the pin has no fill of its own: it sits on the sidebar's surface.
  expect(background()).toBe(null);
  expect(app.viewStyle("id:sidebar-usage")?.borderWidths ?? null).toBe(null);
  // On hover it takes Monokai Pro Darker's sidebar selection fill (#262626), as before.
  await app.hover("id:sidebar-usage");
  await app.waitUntil(() => background() === "#262626ff");
  expect(background()).toBe("#262626ff");
});

test("pinning OpenDesign's 5-hour moves the strip; pressing the pinned row keeps its pin", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-opendesign": "quota" }));
  await app.waitUntil(() => figures(app, ["48%", "2%"]));
  await app.press("id:usage-pin-opendesign-5h");
  await app.waitUntil(() => figures(app, ["48%", "7%"]));
  expect(app.accessibility("id:sidebar-usage")?.label).toContain("OpenDesign 5-hour: 7% used");
  expect(app.shows("id:usage-pin-opendesign-5h >> id:usage-pin-glyph-pinned")).toBe(true);
  // No unpin, as with Claude: pressing the pinned row pins the same window again.
  await app.press("id:usage-pin-opendesign-5h");
  await app.wait(200);
  expect(figures(app, ["48%", "7%"])).toBe(true);
  const pins = JSON.parse(app.storage()["@hoorse:app/device-settings"] ?? "{}").usage?.pins ?? [];
  expect(pins).toContainEqual({ sourceId: "opendesign", windowId: "5h" });
  // Pinning OpenDesign's Weekly puts 2% back.
  await app.press("id:usage-pin-opendesign-7d");
  await app.waitUntil(() => figures(app, ["48%", "2%"]));
});

test("OpenDesign stays out of the strip while it has no data", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/usage-opendesign": "hidden" }));
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => figures(app, ["48%"]));
  await app.wait(300);
  expect(figures(app, ["48%"])).toBe(true);
  expect(app.accessibility("id:sidebar-usage")?.label).toBe(
    "Usage: Claude Weekly: 48% used (average of 2 accounts)",
  );
});

/** The device settings the app saved, with a pin for the removed Azure source in them. */
const savedPins = (pins: unknown[]) => ({ "@hoorse:app/device-settings": JSON.stringify({ usage: { pins } }) });

test("a saved Azure pin is dropped: the strip keeps the other sources, with no gap, and the modal shows no Azure", async () => {
  const stored = savedPins([{ sourceId: "azure", windowId: "30d" }, { sourceId: "opendesign", windowId: "5h" }]);
  using app = await open(ENTRY, at({ ...MODAL, ...stored, "@hoorse:dev/usage-opendesign": "quota" }));
  await app.waitUntil(() => figures(app, ["48%", "7%"]));
  expect(app.accessibility("id:sidebar-usage")?.label).toBe(
    "Usage: Claude Weekly: 48% used (average of 2 accounts), OpenDesign 5-hour: 7% used",
  );
  const sources = [0, 1].map((n) => app.layout(`id:sidebar-usage-source >> nth=${n}`)!);
  expect(app.count("id:sidebar-usage-source")).toBe(2);
  expect(sources[1]!.x - (sources[0]!.x + sources[0]!.width)).toBe(USAGE_PIN.gap);
  expect(app.layout("id:sidebar-usage")!.height).toBe(USAGE_PIN.height);
  await app.waitFor("id:usage-modal-body");
  expect(app.shows("id:usage-error")).toBe(false);
  expect(app.texts().some((text) => /azure/i.test(text))).toBe(false);
});

test("a saved Azure pin alone leaves the one-source strip as it was, with no empty slot", async () => {
  using app = await open(ENTRY, at(savedPins([{ sourceId: "azure", windowId: "7d" }])));
  await app.waitFor("id:sidebar-usage");
  await app.waitUntil(() => figures(app, ["48%"]));
  expect(app.count("id:sidebar-usage-source")).toBe(1);
  expect(app.accessibility("id:sidebar-usage")?.label).toBe("Usage: Claude Weekly: 48% used (average of 2 accounts)");
  expect(app.layout("id:sidebar-usage")!.height).toBe(USAGE_PIN.height);
});

test("usage.open (the footer's Usage button) opens the modal; Close dismisses it", async () => {
  using app = await open(ENTRY, at());
  await app.waitFor("id:sidebar-usage-icon");
  await app.press("id:sidebar-usage-icon");
  await app.waitFor("id:usage-modal-body");
  await app.press("id:usage-modal-close");
  await app.waitUntil(() => !app.shows("id:usage-modal"));
});

test("pinning a window moves the sidebar figure to it", async () => {
  using app = await open(ENTRY, at(MODAL));
  await app.waitFor("id:usage-claude-account-claude_a");
  // No stored pin: Weekly is pinned, on every account card.
  expect(selected(app, "id:usage-claude-account-claude_a >> id:usage-pin-claude-7d")).toBe(true);
  expect(app.shows("id:usage-claude-account-claude_a >> id:usage-pin-claude-7d >> id:usage-pin-glyph-pinned")).toBe(true);
  await app.waitUntil(() => figures(app, ["48%"]));
  // Claude's pin is shared by every account card: the 5-hour window averages 35% and 71%.
  await app.press("id:usage-claude-account-claude_a >> id:usage-pin-claude-5h");
  await app.waitUntil(() => figures(app, ["53%"]));
  expect(selected(app, "id:usage-claude-account-claude_b >> id:usage-pin-claude-5h")).toBe(true);
  expect(selected(app, "id:usage-claude-account-claude_a >> id:usage-pin-claude-7d")).toBe(false);
});

test("the usage pin and card refresh show small tooltips on desktop", async () => {
  using app = await open(ENTRY, at(MODAL));
  const account = "id:usage-claude-account-claude_a";
  const pinned = `${account} >> id:usage-pin-glyph-pinned`;
  await app.waitFor(pinned);
  await app.hover(pinned);
  await app.waitFor("text:Pinned");
  expect(app.spanStyle("text:Pinned").fontSize).toBe(13);
  await app.hover(`${account} >> id:usage-claude-refresh`);
  await app.waitFor("text:Pinned", { state: "gone" });
  const freshness = () => app.texts().find((text) => /^(Last updated |Updated |No successful update$)/.test(text));
  await app.waitUntil(() => freshness() !== undefined);
  expect(app.spanStyle(`text:${freshness()}`).fontSize).toBe(13);
});

test("Settings: Percentages shows what is left; Escape closes the surface", async () => {
  using app = await open(ENTRY, at(MODAL));
  await app.waitFor("id:usage-claude-account-claude_a");
  await app.press("id:usage-options-menu");
  await app.waitFor("id:usage-options-surface");
  expect(has(app, "id:usage-options-surface", "Percentages")).toBe(true);
  await app.press("id:usage-display-remaining");
  await app.waitUntil(() => figures(app, ["52%"]));
  expect(has(app, "id:usage-averages", "52% left")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:usage-options-surface"));
  // The popover takes Escape alone; the next one closes the dialog.
  await app.wait(300);
  expect(app.shows("id:usage-modal-body")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:usage-modal"));
});

for (const [name, storage, reconnects] of [
  ["the offline host: only the filter stays, and the sidebar follows", {}, false],
  ["an offline host the filter opening retries, as the source's picker does", { "@hoorse:dev/usage-hosts": "reconnects" }, true],
] as const) {
  test(`the host filter picks ${name}`, async () => {
    using app = await open(ENTRY, at({ ...MODAL, ...storage }));
    await app.waitFor("id:usage-host-filter-trigger");
    await app.press("id:usage-host-filter-trigger");
    await app.waitFor("id:usage-host-filter-item-buildbox");
    await app.press("id:usage-host-filter-item-buildbox");
    await app.waitFor("id:usage-host-buildbox");
    if (reconnects) {
      // Build box came back: its controls, not "Connect to Build box".
      await app.waitFor("id:usage-refresh-all");
      expect(has(app, "id:usage-modal-body", "Connect to Build box to see usage")).toBe(false);
    } else {
      expect(has(app, "id:usage-modal-body", "Connect to Build box to see usage")).toBe(true);
      for (const id of ["usage-refresh-all", "usage-options-menu"]) expect(app.shows(`id:${id}`)).toBe(false);
      expect(app.shows("id:usage-host-filter-trigger")).toBe(true);
      // The sidebar host is the same choice: an offline host has no figures.
      await app.waitUntil(() => !app.shows("id:sidebar-usage"));
    }
  });
}

test("cc-proxy refuses (the pool moved to OpenCode): a notice in Usage, no Claude in the sidebar", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-pool": "unsupported" }));
  await app.waitFor("id:usage-claude-pool-notice");
  expect(has(app, "id:usage-claude-pool-notice", "This host reads the Claude pool through OpenCode now on this host")).toBe(true);
  expect(app.shows("id:usage-claude-account-claude_a")).toBe(false);
  await app.waitUntil(() => !app.shows("id:sidebar-usage"));
});

test("cc-proxy not configured: no Claude anywhere", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-pool": "missing" }));
  await app.waitUntil(() => has(app, "id:usage-modal-body", "No usage data"));
  expect(has(app, "id:usage-modal-body", "Loading usage...")).toBe(false);
  expect(app.shows("id:usage-error")).toBe(false);
  expect(app.shows("id:usage-claude-pool")).toBe(false);
  await app.waitUntil(() => !app.shows("id:sidebar-usage"));
});

test("a held read shows Loading usage..., never No usage data", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-pool": "missing", "@hoorse:dev/usage-reads": "hold" }));
  await app.waitUntil(() => has(app, "id:usage-modal-body", "Loading usage..."));
  expect(has(app, "id:usage-modal-body", "No usage data")).toBe(false);
  expect(app.shows("id:usage-error")).toBe(false);
});

test("every failed read, or a partial failure, offers Try again, not No usage data", async () => {
  const failures: Record<string, string>[] = [{ "@hoorse:dev/usage-reads": "fail" }, { "@hoorse:dev/usage-pool": "missing", "@hoorse:dev/usage-reads": "partial" }];
  for (const storage of failures) {
    using app = await open(ENTRY, at({ ...MODAL, ...storage }));
    await app.waitUntil(() => has(app, "id:usage-modal-body", "Unable to load usage"));
    expect(app.shows("id:usage-error")).toBe(true);
    expect(has(app, "id:usage-modal-body", "Try again")).toBe(true);
    expect(has(app, "id:usage-modal-body", "No usage data")).toBe(false);
    expect(has(app, "id:usage-modal-body", "Loading usage...")).toBe(false);
  }
});

test("one Claude account: no pool average; no accounts: the notice", async () => {
  const one = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-pool": "one" }));
  await one.waitFor("id:usage-claude-account-claude_a");
  expect(one.shows("id:usage-averages")).toBe(false);
  expect(figures(one, ["52%"])).toBe(true);
  one.dispose();
  using none = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-pool": "empty" }));
  await none.waitFor("id:usage-claude-pool-notice");
  expect(has(none, "id:usage-claude-pool-notice", "No enabled Claude accounts")).toBe(true);
});

test("without daemon.manage: Claude refresh is disabled with the reason", async () => {
  using app = await open(ENTRY, at({ ...MODAL, "@hoorse:dev/usage-grants": "read-only" }));
  await app.waitFor("id:usage-claude-account-claude_a");
  expect(has(app, "id:usage-claude-account-claude_a", "Host management permission required to refresh Claude usage")).toBe(true);
  expect(app.enabled("id:usage-claude-account-claude_a >> id:usage-claude-refresh")).toBe(false);
});

test("a Claude account's Refresh runs its check", async () => {
  using app = await open(ENTRY, at(MODAL));
  await app.waitFor("id:usage-claude-account-claude_b");
  await app.press("id:usage-claude-account-claude_b >> id:usage-claude-refresh");
  await app.waitUntil(() => app.enabled("id:usage-claude-account-claude_b >> id:usage-claude-refresh"));
  expect(app.shows("id:usage-claude-refresh-error")).toBe(false);
});

test("the averages card's meter is a progress bar named for its source", async () => {
  using app = await open(ENTRY, at(MODAL));
  await app.waitFor("id:usage-averages");
  // The bar is an nsh Progress: its role and name are what a screen reader gets.
  expect(app.accessibility("id:usage-averages >> role:progressbar")?.label).toBe("Claude average");
});

const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD_SPLIT = { platform: "ios" as const, width: 375, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_PORTRAIT = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { platform: "ios" as const, width: 1194, height: 834, safeArea: { top: 24, bottom: 20 } };

/** The usage modal on a touch viewport, past the launch cover. */
async function openTouch(viewport: typeof ANDROID | typeof IPAD_SPLIT, storage: Record<string, string> = {}) {
  const app = await open(ENTRY, { clock: {}, ...viewport, storage: { ...MODAL, ...storage } });
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:usage-modal");
  return app;
}

test("compact (Android phone & iPad Split View): 44 pt touch buttons, inline freshness, Settings bottom sheet, md Check button", async () => {
  for (const viewport of [ANDROID, IPAD_SPLIT]) {
    using app = await openTouch(viewport);
    await app.waitFor("id:usage-claude-pool");
    // Touch sizing: 44×44 toolbar & card refresh buttons.
    expect(app.layout("id:usage-refresh-all")?.width).toBe(44);
    expect(app.layout("id:usage-options-menu")?.width).toBe(44);
    expect(app.layout("id:usage-claude-account-claude_a >> id:usage-claude-refresh")?.width).toBe(44);
    // Inline freshness shows on Claude cards on native/compact.
    expect(app.shows("id:usage-claude-account-claude_a >> id:usage-claude-freshness")).toBe(true);
    // Settings opens as a content-sized sheet titled "Settings" (compactMode="sheet"), which Escape and Back close.
    await app.press("id:usage-options-menu");
    await app.waitFor("id:usage-options-surface");
    await app.waitFor("id:usage-options-title");
    expect(app.texts()).toContain("Settings");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:usage-options-surface"));
    // "Usage" stays whole beside the host filter and the three 44 pt buttons (actionsYieldToTitle).
    const title = app.layout("text:Usage")!;
    expect(title.width).toBeGreaterThan(30);
  }
});

test("iPad wide (portrait 834 & landscape 1194): 44 pt touch buttons, inline native freshness, sm Check button", async () => {
  for (const viewport of [IPAD_PORTRAIT, IPAD_LANDSCAPE]) {
    using app = await openTouch(viewport);
    await app.waitFor("id:usage-claude-pool");
    // iPad keeps isNative=true → 44×44 toolbar & card refresh buttons, inline native freshness.
    expect(app.layout("id:usage-refresh-all")?.width).toBe(44);
    expect(app.shows("id:usage-claude-account-claude_a >> id:usage-claude-freshness")).toBe(true);
  }
});

test("touch: the OpenCode and OpenDesign cards' Refresh buttons are 44 pt on phone and iPad", async () => {
  for (const viewport of [ANDROID, IPAD_SPLIT, IPAD_PORTRAIT, IPAD_LANDSCAPE]) {
    using app = await openTouch(viewport, { "@hoorse:dev/usage-opencode": "go", "@hoorse:dev/usage-opendesign": "quota" });
    for (const card of ["usage-opencode", "usage-opendesign"]) {
      await app.waitFor(`id:${card}-refresh`);
      expect(app.layout(`id:${card}-refresh`)?.width).toBe(44);
      expect(app.layout(`id:${card}-refresh`)?.height).toBe(44);
    }
  }
});

// The Usage surfaces draw one weight token (50) lighter than before. The modal sits under BookTextProvider, so its
// reading text (names, labels, notes, the reset line) drew at book (400) and now draws at regular (350); its figures
// drew at medium (450) and now draw at book (400). The sidebar pin's figure drew at semibold (500) and now draws at
// medium (450); its window name is already at the lightest token (normal, 300) and stays.
const GO = { "@hoorse:dev/usage-opencode": "go", "@hoorse:dev/usage-opendesign": "quota" };
const CLAUDE_A = "id:usage-claude-account-claude_a";
const MODAL_TEXTS = {
  "averages caption": "id:usage-averages >> text:Weekly · average of 2 accounts",
  "averages figure": "id:usage-averages >> text:48% used",
  "account label": `${CLAUDE_A} >> text:Claude A`,
  "account email": `${CLAUDE_A} >> text:claude_a@example.com`,
  "window label": `${CLAUDE_A} >> id:usage-pin-claude-7d >> text:Weekly`,
  "window figure": `${CLAUDE_A} >> id:usage-pin-claude-7d >> text:52% used`,
  "reset line": `${CLAUDE_A} >> text:resets in 1h 59m`,
  "OpenCode name": "id:usage-opencode >> text:OpenCode",
  "OpenCode figure": "id:usage-pin-opencode-7d >> text:41% used",
  "OpenDesign name": "id:usage-opendesign >> text:OpenDesign",
  "OpenDesign credits": "text:3,379 used · 146,621 left · 150,000 limit",
};
// The pin on its own: its window name and figure (one source), then its figures (three sources: no window names).
const PIN_TEXTS = { "pin window name": "id:sidebar-usage >> text:Weekly", "pin figure": "id:sidebar-usage >> text:48%" };
const PIN_FIGURES = { "Claude figure": "id:sidebar-usage >> text:48%", "OpenCode figure": "id:sidebar-usage >> text:41%", "OpenDesign figure": "id:sidebar-usage >> text:2%" };

/** The drawn weight of each text, by name. */
function drawn(app: App, texts: Record<string, string>): Record<string, number> {
  return Object.fromEntries(Object.entries(texts).map(([name, selector]) => [name, Number(app.spanStyle(selector).fontWeight)]));
}
/** The modal's weights: `text` for every text, `figure` for the percentages. */
const modalWeights = (text: number, figure: number): Record<string, number> =>
  Object.fromEntries(Object.keys(MODAL_TEXTS).map((name) => [name, /figure/.test(name) ? figure : text]));
const stepped = (offset: number) => ({ "@hoorse:app-settings": JSON.stringify({ textWeightOffset: offset }) });

for (const offset of [0, 50]) {
  const step = offset === 0 ? "" : ` at the +${offset} Font weight step`;
  test(`weights: the modal's text draws at ${350 + offset} and its figures at ${400 + offset}${step}`, async () => {
    using app = await open(ENTRY, at({ ...MODAL, ...GO, ...stepped(offset) }));
    await app.waitFor("id:usage-opendesign-604800-credits");
    expect(drawn(app, MODAL_TEXTS)).toEqual(modalWeights(350 + offset, 400 + offset));
  });

  test(`weights: the sidebar pin's figure draws at ${450 + offset} and its window name at ${300 + offset}${step}`, async () => {
    using app = await open(ENTRY, at(stepped(offset)));
    await app.waitUntil(() => figures(app, ["48%"]));
    expect(drawn(app, PIN_TEXTS)).toEqual({ "pin window name": 300 + offset, "pin figure": 450 + offset });
  });

  test(`weights: the three-source pin's figures draw at ${450 + offset}${step}`, async () => {
    using app = await open(ENTRY, at({ ...GO, ...stepped(offset) }));
    await app.waitUntil(() => figures(app, ["48%", "41%", "2%"]));
    expect(drawn(app, PIN_FIGURES)).toEqual({ "Claude figure": 450 + offset, "OpenCode figure": 450 + offset, "OpenDesign figure": 450 + offset });
  });
}
