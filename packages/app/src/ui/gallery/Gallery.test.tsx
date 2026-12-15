// Headless interaction tests of the UI gallery (desktop platform: menus cascade, right clicks exist).
//   nsh test src/ui/gallery/Gallery.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { projectIconTextSize } from "../controls/project-icon";
import { GALLERY_SECTIONS } from "./Gallery";

async function openGallery(page?: string): Promise<App> {
  const app = await open("./entry.tsx", { platform: "macos", width: 1200, height: 800 });
  await app.waitFor("id:page-typography");
  if (page) {
    await app.press(`id:nav-${page}`);
    await app.waitFor(`id:page-${page}`);
  }
  return app;
}

const shows = (app: App, text: string) => app.texts().includes(text);
/** Waits for `selector` to leave the screen (overlays play their exit transition first). */
const gone = (app: App, selector: string) => app.waitUntil(() => !app.shows(selector));

test("every gallery page renders from the sidebar", async () => {
  const app = await openGallery();
  for (const section of GALLERY_SECTIONS) {
    await app.press(`id:nav-${section.id}`);
    await app.waitFor(`id:page-${section.id}`);
    expect(app.accessibility(`id:nav-${section.id}`)?.selected).toBe(true);
  }
});

test("buttons label, tooltips show on hover", async () => {
  const app = await openGallery("buttons");
  expect(app.accessibility("id:btn-default-md")?.label).toBe("default");
  await app.hover("id:tooltip-trigger");
  await app.waitFor("text:Open command center");
  await app.hover("id:iconbtn-sidebar");
  await app.waitFor("text:Toggle sidebar");
});

test("switches toggle", async () => {
  const app = await openGallery("toggles");
  expect(app.accessibility("id:switch-off")?.checked).toBe("false");
  await app.press("id:switch-off");
  expect(app.accessibility("id:switch-off")?.checked).toBe("true");
  await app.press("id:switch-on");
  expect(app.accessibility("id:switch-on")?.checked).toBe("false");
});

test("fields take text and clear", async () => {
  const app = await openGallery("fields");
  await app.type("id:field-name", "Ada");
  expect(app.value("id:field-name")).toBe("Ada");
  await app.waitFor("text:name: Ada");
  await app.type("id:search", "pas");
  expect(app.value("id:search")).toBe("pas");
  await app.press("id:search-clear");
  expect(app.value("id:search")).toBe("");
});

test("select picks an option; disabled options stay out", async () => {
  const app = await openGallery("selects");
  await app.press("id:select-model");
  await app.waitFor("role:option[GPT-5]");
  expect(app.enabled("role:option[Gemini Pro]")).toBe(false);
  await app.press("role:option[GPT-5]");
  await app.waitFor("text:model: gpt · sm: none");
  await gone(app, "role:listbox");
  // The searchable one filters.
  await app.press("id:select-sm");
  await app.type("id:select-sm-search", "opus");
  expect(app.count("role:option")).toBe(1);
  await app.press("role:option[Claude Opus]");
  await app.waitFor("text:model: gpt · sm: opus");
});

test("combobox filters and picks several", async () => {
  const app = await openGallery("selects");
  await app.type("id:combo-input", "doc");
  await app.waitFor("role:option[docs]");
  await app.press("role:option[docs]");
  await app.waitFor("text:paths: docs");
  await app.clear("id:combo-input");
  await app.type("id:combo-input", "src");
  await app.press("role:option[src]");
  await app.waitFor("text:paths: docs, src");
});

test("dropdown trigger opens its menu", async () => {
  const app = await openGallery("selects");
  await app.press("text:main");
  await app.press("role:menuitemradio[develop]");
  await app.waitFor("text:branch: develop");
});

test("menu items, submenus and keep-open items", async () => {
  const app = await openGallery("menus");
  await app.press("id:menu-trigger");
  expect(app.enabled("role:menuitem[Archive]")).toBe(false);
  await app.press("role:menuitem[Rename]");
  await app.waitFor("text:last: rename · sort: recent · wrap: on");
  await gone(app, "role:menu");

  await app.press("id:menu-trigger");
  await app.press("id:menu-sort");
  expect(app.accessibility("id:menu-sort")?.expanded).toBe(true);
  await app.press("role:menuitemradio[status]");
  await app.waitFor("text:last: rename · sort: status · wrap: on");
  // Reopening during the exit transition brings the submenu back open (nsh/base): let it finish.
  await gone(app, "role:menu");

  await app.press("id:menu-trigger");
  await app.press("role:menuitemcheckbox[Wrap lines]");
  expect(app.shows("role:menu")).toBe(true);
  expect(app.accessibility("role:menuitemcheckbox[Wrap lines]")?.checked).toBe("false");
  await app.keyboard.press("escape");
  await gone(app, "role:menu");
  await app.waitFor("text:last: rename · sort: status · wrap: off");
});

test("context menu opens on right click", async () => {
  const app = await openGallery("menus");
  await app.rightClick("id:ctx-area");
  await app.waitFor("role:menuitem[Open]");
  await app.press("role:menuitem[Remove]");
  await app.waitFor("text:last: ctx-remove · sort: recent · wrap: on");
});

test("confirm dialog resolves true and false", async () => {
  const app = await openGallery("overlays");
  await app.press("id:confirm-open");
  await app.waitFor("id:confirm-dialog");
  expect(shows(app, "Delete session?")).toBe(true);
  await app.press("id:confirm-dialog-confirm");
  await app.waitFor("text:confirm: confirmed");
  await gone(app, "id:confirm-dialog");
  await app.press("id:confirm-open");
  await app.press("id:confirm-dialog-cancel");
  await app.waitFor("text:confirm: cancelled");
});

test("toasts show and go after 2200 ms", async () => {
  const app = await open("./entry.tsx", { platform: "macos", width: 1200, height: 800, clock: {} });
  await app.waitFor("id:page-typography");
  await app.press("id:nav-overlays");
  await app.press("id:toast-copied");
  await app.waitFor("text:Copied path");
  await app.clock!.runFor(2000);
  expect(shows(app, "Copied path")).toBe(true);
  await app.clock!.runFor(500);
  expect(shows(app, "Copied path")).toBe(false);
  await app.press("id:toast-error");
  await app.waitFor("text:Failed to connect");
  await app.press("id:toast-default");
  await app.waitFor("text:Session renamed");
  expect(shows(app, "Failed to connect")).toBe(false);
});

test("tabs select and close", async () => {
  const app = await openGallery("tabs");
  await app.press("id:tab-side-chat");
  await app.waitFor("text:selected: side-chat · open: 4");
  expect(app.accessibility("id:tab-side-chat")?.selected).toBe(true);
  await app.press("label:Close Gallery.tsx");
  await app.waitFor("text:selected: side-chat · open: 3");
});

test("tabs: a tab's status mark sits past its glyph's bottom-right corner", async () => {
  const app = await openGallery("tabs");
  await app.waitFor("id:st-running-icon");
  // The glyph's 14 pt frame; the mark's right and bottom edges past the frame's.
  const past = (id: string) => {
    const icon = app.layout(`id:${id}-icon`)!;
    const mark = app.layout(`id:${id}-icon-mark`)!;
    return { width: mark.width, height: mark.height, right: mark.x + mark.width - (icon.x + icon.width), bottom: mark.y + mark.height - (icon.y + icon.height), icon };
  };
  // Running: the ring's 14 pt frame, 5 pt out (getStatusRingOffset(-2, 8)), read as progress.
  expect(past("st-running")).toMatchObject({ width: 14, height: 14, right: 5, bottom: 5 });
  expect(app.accessibility("id:st-running-icon-mark")).toMatchObject({ role: "progressbar", label: "Agent running" });
  expect(past("st-running").icon.width).toBe(14);
  // Needs input: the 12 pt alert, 3 pt out.
  expect(past("st-needs")).toMatchObject({ width: 12, height: 12, right: 3, bottom: 3 });
  // Failed and attention: the 8 pt dot, 2 pt out; attention's unread dot stays at the top-right.
  expect(past("st-failed")).toMatchObject({ width: 8, height: 8, right: 2, bottom: 2 });
  expect(past("st-attention")).toMatchObject({ width: 8, height: 8, right: 2, bottom: 2 });
  const icon = app.layout("id:st-attention-icon")!;
  const unread = app.layout("id:st-attention-unread")!;
  expect(unread.y).toBe(icon.y - 2);
  expect(unread.x + unread.width).toBe(icon.x + icon.width + 2);
  // No status: the glyph alone.
  expect(app.count("id:st-idle-icon-mark")).toBe(0);
  // A status change keeps the tab's row (keyed by id): selecting another tab leaves its mark in place.
  await app.press("id:st-failed");
  expect(app.accessibility("id:st-failed")?.selected).toBe(true);
  expect(past("st-running")).toMatchObject({ width: 14, right: 5, bottom: 5 });
});

test("settings rows: switch and select", async () => {
  const app = await openGallery("settings");
  await app.press("label:Notifications");
  await app.waitFor("text:notify: off · send: enter");
  await app.press("id:settings-send >> text:Enter");
  await app.press("role:menuitemradio[⌘ Enter]");
  await app.waitFor("text:notify: off · send: mod-enter");
});

test("pressables: rows select, variants press, expanded reaches screen readers", async () => {
  const app = await openGallery("pressables");
  expect(app.accessibility("id:pressable-app")?.selected).toBe(true);
  await app.press("id:pressable-readme");
  await app.waitFor("text:last: readme · sort open: no");
  expect(app.accessibility("id:pressable-readme")?.selected).toBe(true);
  expect(app.accessibility("id:pressable-app")?.selected).toBe(false);
  expect(app.accessibility("id:pressable-sort")?.expanded ?? false).toBe(false);
  await app.press("id:pressable-sort");
  await app.waitFor("text:last: readme · sort open: yes");
  expect(app.accessibility("id:pressable-sort")?.expanded).toBe(true);
  expect(app.accessibility("id:iconbtn-expanded")?.expanded).toBe(true);
  await app.press("id:iconbtn-expanded");
  expect(app.accessibility("id:iconbtn-expanded")?.expanded).toBe(false);
  await app.press("id:btn-bare-back");
  await app.waitFor("text:last: back · sort open: no");
  expect(app.accessibility("id:btn-bare-back")?.label).toBe("Back");
  await app.press("id:btn-tile-primary");
  await app.waitFor("text:last: direct · sort open: no");
});

test("IconButton expanded: a panel toggle is announced, not highlighted; a popup trigger highlights while open", async () => {
  const app = await openGallery("pressables");
  // Icon buttons highlight on `open` (a menu trigger's state) only; the panel toggle sets none.
  // The toggle shares Sort's state: pressing Sort opens it with the pointer elsewhere.
  await app.press("id:pressable-sort");
  expect(app.accessibility("id:iconbtn-expanded")?.expanded).toBe(true);
  expect(app.viewStyle("id:iconbtn-expanded")?.backgroundColor ?? null).toBe(null);
  expect(app.accessibility("id:iconbtn-popup-open")?.expanded).toBe(true);
  // `interaction-highlight`: the theme's text at 4 %.
  expect(app.viewStyle("id:iconbtn-popup-open")?.backgroundColor).toBe("#f7f1ff0a");
});

test("IconButton tooltipDelay holds the tooltip for 300 ms", async () => {
  const app = await open("./entry.tsx", { platform: "macos", width: 1200, height: 800, clock: {} });
  await app.waitFor("id:page-typography");
  await app.press("id:nav-pressables");
  await app.waitFor("id:page-pressables");
  await app.hover("id:iconbtn-expanded");
  await app.clock!.runFor(250);
  expect(shows(app, "Toggle sidebar")).toBe(false);
  await app.clock!.runFor(100);
  expect(shows(app, "Toggle sidebar")).toBe(true);
});

test("ContextMenu width sets the popup's width", async () => {
  const app = await openGallery("menus");
  await app.rightClick("id:ctx-area-wide");
  await app.waitFor("role:menuitem[Reveal in Finder]");
  expect(app.layout("role:menu")?.width).toBe(240);
  await app.press("role:menuitem[Reveal in Finder]");
  await app.waitFor("text:last: ctx-reveal · sort: recent · wrap: on");
});

test("ContextMenu: its trigger's tooltip stays shut while it is open, so the first Escape closes it", async () => {
  const app = await openGallery("tabs");
  // The pointer rests on the tab through the right click (a tab's tooltip comes after 400 ms). Radix shuts a trigger's
  // tooltip on the pointer down that opens its context menu; over the menu it would take the first Escape.
  await app.hover("id:tab-file");
  await app.rightClick("id:tab-file");
  await app.waitFor("role:menuitem[Close tab]");
  await app.wait(600);
  // The tab's label only: no tooltip below it.
  expect(app.count("text:Gallery.tsx")).toBe(1);
  await app.keyboard.press("escape");
  await app.waitFor("role:menu", { state: "gone", timeout: 1000 });
});

test("tabs: a tab's context menu, none on a tab with menu: false", async () => {
  const app = await openGallery("tabs");
  await app.rightClick("id:tab-file");
  await app.waitFor("role:menuitem[Close tab]");
  expect(app.layout("role:menu")?.width).toBe(240);
  await app.press("role:menuitem[Close tab]");
  await app.waitFor("text:selected: agent · open: 3");
  await gone(app, "role:menu");
  await app.rightClick("id:tab-agent");
  await app.wait(200);
  expect(app.shows("role:menu")).toBe(false);
  await app.press("id:tab-side-chat");
  expect(app.accessibility("id:tab-side-chat")?.selected).toBe(true);
});

test("the zoomable image shows its toolbar on hover, with zoom in enabled and reset at the fit", async () => {
  const app = await openGallery("code-media");
  await app.hover("id:zoom-image");
  expect(app.accessibility("id:zoom-image >> id:zoom-image-zoom-in")?.disabled).toBe(false);
  expect(app.accessibility("id:zoom-image >> id:zoom-image-reset")?.disabled).toBe(true);
});

test("inline rename: typing in another input commits on blur", async () => {
  const app = await openGallery("sidebar-kit");
  await app.press("id:rename-start");
  await app.waitFor("id:rename-field");
  expect(app.value("id:rename-field")).toBe("Fix the flaky login test");
  // Typing in another input takes the focus: the field commits on blur.
  await app.type("id:bare-input", "abc");
  await app.waitFor("text:outcome: commit (blur)");
  await app.waitFor("text:value: abc");
  expect(app.shows("id:rename-field")).toBe(false);
});

test("ProjectIcon sizes the initial from its tile: 80 % of the tile, at least 12 pt, semibold", async () => {
  // The cap height is ~0.7 em, so 80 % of the tile is a cap that fills about 56 % of the square; the 12 pt
  // floor only lifts the 14 pt tile (to 60 %).
  expect(projectIconTextSize(22)).toBe(17.5);
  expect(projectIconTextSize(26)).toBe(21);
  expect(projectIconTextSize(16)).toBe(13);
  expect(projectIconTextSize(14)).toBe(12);
  expect(projectIconTextSize(40)).toBe(32);
  expect(projectIconTextSize(10)).toBe(12);
  const app = await openGallery("sidebar-kit");
  const cases = [
    { text: "P", tile: 16, font: 13 },
    { text: "P", tile: 14, font: 12 },
    { text: "N", tile: 24, font: 19 },
    { text: "N", tile: 32, font: 25.5 },
  ];
  for (const [index, row] of cases.entries()) {
    const fallback = `id:project-icon-fallback >> nth=${index}`;
    expect(app.layout(fallback)?.width).toBe(row.tile);
    const span = app.spanStyle(`${fallback} >> text:${row.text}`);
    expect(span.fontSize).toBe(row.font);
    expect(span.fontWeight).toBe(600);
    expect(span.fontSize / row.tile).toBeGreaterThanOrEqual(0.79);
    expect(span.fontSize / row.tile).toBeLessThanOrEqual(0.86);
    expect(span.fontSize).toBeGreaterThanOrEqual(12);
  }
  expect(app.layout("id:scroll-no-bar")?.height).toBeGreaterThan(0);
});

test("radio group: the arrow keys move the focus and check, wrapping", async () => {
  const app = await openGallery("timeline-kit");
  expect(app.accessibility("id:plan-build")?.checked).toBe("true");
  await app.press("id:plan-plan");
  await app.waitFor("text:answer: plan");
  await app.press("id:plan-focus");
  await app.keyboard.press("down");
  await app.waitFor("text:answer: build");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.waitFor("text:answer: plan");
  await app.keyboard.press("up");
  await app.waitFor("text:answer: skip");
  expect(app.accessibility("id:plan-skip")?.checked).toBe("true");
  expect(app.accessibility("id:plan-plan")?.checked).toBe("false");
});

test("hover card stays closed while its popover is open", async () => {
  const app = await openGallery("timeline-kit");
  await app.hover("id:stats-trigger");
  await app.waitFor("text:Stats preview (hover)");
  await app.press("id:stats-trigger");
  await app.waitFor("text:Pinned stats (press)");
  await gone(app, "text:Stats preview (hover)");
  await app.hover("id:plan-skip");
  await app.wait(400);
  await app.hover("id:stats-trigger");
  await app.wait(300);
  expect(app.shows("text:Stats preview (hover)")).toBe(false);
  await app.keyboard.press("escape");
  await gone(app, "text:Pinned stats (press)");
  await app.hover("id:plan-skip");
  await app.wait(400);
  await app.hover("id:stats-trigger");
  await app.waitFor("text:Stats preview (hover)");
});

test("diff fills", async () => {
  const app = await openGallery("timeline-kit");
  expect(app.viewStyle("id:diff-row-add")?.backgroundColor).toBe("#7bd88f1c");
  expect(app.viewStyle("id:diff-row-remove")?.backgroundColor).toBe("#fc618d1c");
});

test("select rows put the check at the row's end (comboboxItemTrailingContainer marginLeft auto)", async () => {
  const app = await openGallery("selects");
  await app.press("id:select-model");
  await app.waitFor("role:option[GPT-5]");
  const option = app.layout("role:option[Claude Opus]")!;
  const check = app.layout("role:option[Claude Opus] >> id:list-row-check")!;
  // 16 pt slot, then the row's 12 pt padding.
  expect(Math.round(option.x + option.width - (check.x + check.width))).toBe(12);
});

test("discs: a loading disc is busy", async () => {
  const app = await openGallery("composer-kit");
  expect(app.accessibility("id:disc-loading")?.busy).toBe(true);
});

test("search input: a borderless row that types like an input", async () => {
  const app = await openGallery("composer-kit");
  await app.type("id:search-inline", "son");
  await app.waitFor("text:query: son");
  expect(app.accessibility("id:search-inline")?.label).toBe("Search models...");
});

test("select: placement, align, popup min width, a custom trigger and option test ids", async () => {
  const app = await openGallery("composer-kit");
  await app.press("id:select-thinking");
  await app.waitFor("id:thinking-high");
  const trigger = app.layout("id:select-thinking")!;
  const list = app.layout("role:listbox")!;
  // Above the trigger, its start edge at the trigger's (inside the 1 pt border), 200 wide with the border.
  expect(list.y + list.height).toBeLessThan(trigger.y);
  expect(list.x - 1).toBe(trigger.x);
  expect(list.width + 2).toBe(200);
  await app.press("id:thinking-high");
  await app.waitFor("text:thinking: high");
});

test("text field: settings boxes, right aligned, read only, number pad, commit on blur", async () => {
  const app = await openGallery("settings-fields");
  await app.type("id:field-number", "12a3");
  expect(app.texts()).toContain("committed 10000");
  await app.keyboard.press("enter");
  await app.waitFor("text:committed 123");
  await expect(app.type("id:field-readonly", "x")).rejects.toThrow(/not editable/);
  expect(app.accessibility("id:field-readonly")?.disabled).toBe(false);
});

test("code text takes the code face's weight", async () => {
  const app = await openGallery("settings-fields");
  const weight = app.texts().find((t) => t.includes(" · weight "))!;
  const style = app.spanStyle("text:const amount = cents / 100;");
  const face = weight.split(" · weight ")[1];
  if (face === "none") expect(style.fontWeight).toBe(400);
  else expect(String(style.fontWeight)).toBe(face);
});

test("combobox popover: arrows and Return pick, the query ranks, empty line, error footer, Escape", async () => {
  const app = await openGallery("picker-kit");
  const bg = (id: string) => app.viewStyle(`id:${id}`)?.backgroundColor ?? null;
  await app.press("id:branch-trigger");
  await app.waitFor("id:branch-option-main");
  // At least 280 wide (border included); the highlight starts on the chosen branch, which has the check.
  expect(app.layout("id:branch-picker")!.width + 2).toBeGreaterThanOrEqual(280);
  expect(app.accessibility("id:branch-option-feature/retry-jitter")?.selected).toBe(true);
  expect(bg("branch-option-feature/retry-jitter")).not.toBe(null);
  expect(bg("branch-option-main")).toBe(null);
  await app.keyboard.press("down");
  expect(bg("branch-option-fix/main-crash")).not.toBe(null);
  expect(bg("branch-option-feature/retry-jitter")).toBe(null);
  await app.keyboard.press("enter");
  await app.waitFor("text:branch: fix/main-crash · picks: 1 · open: no");

  await app.press("id:branch-trigger");
  await app.type("id:branch-search", "MAIN");
  expect(app.shows("id:branch-option-fix/main-crash")).toBe(true);
  expect(app.shows("id:branch-option-release/1.2")).toBe(false);
  await app.keyboard.press("enter");
  await app.waitFor("text:branch: main · picks: 2 · open: no");

  await app.press("id:branch-trigger");
  await app.type("id:branch-search", "zzz");
  await app.waitFor("id:combobox-empty-text");
  expect(app.texts()).toContain("No branches found.");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:branch-search"));

  await app.press("id:branch-toggle-error");
  await app.press("id:branch-trigger");
  await app.waitFor("text:Could not load branches. Reopen the picker to try again.");
  expect(app.shows("id:combobox-empty-text")).toBe(false);
});


test("host filter: a popover (no search) of All hosts and each host, local first, with its dot; the choice is checked and labels the pill", async () => {
  const app = await openGallery("hosts-kit");
  expect(app.shows("id:demo-host-filter-trigger >> text:All hosts")).toBe(true);
  expect(app.accessibility("id:demo-host-filter-trigger")?.label).toBe("Filter: All hosts");
  expect(app.shows("id:demo-host-filter-fixed >> text:Build box")).toBe(true);
  expect(app.texts()).toContain("laptop retries: 0");
  await app.press("id:demo-host-filter-trigger");
  await app.waitFor("id:demo-host-filter-item-buildbox");
  // A non-searchable host picker, not a menu: no search row, plain rows.
  expect(app.shows("id:demo-host-filter")).toBe(true);
  expect(app.shows("role:menu")).toBe(false);
  expect(app.shows("id:demo-host-filter >> role:textbox")).toBe(false);
  // All hosts, then the local host, then the rest in order.
  const ys = ["__all_hosts__", "local", "buildbox", "laptop"].map((id) => app.layout(`id:demo-host-filter-item-${id}`)!.y);
  expect([...ys].sort((p, q) => p - q)).toEqual(ys);
  expect(app.accessibility("id:demo-host-filter-item-__all_hosts__")?.selected).toBe(true);
  expect(app.accessibility("id:demo-host-filter-item-buildbox")?.selected).toBe(false);
  // Opening it retried the offline host (retryOfflineHosts).
  await app.waitFor("text:laptop retries: 1");
  await app.press("id:demo-host-filter-item-buildbox");
  await app.waitFor("text:host: buildbox");
  await app.waitUntil(() => !app.shows("id:demo-host-filter"));
  expect(app.shows("id:demo-host-filter-trigger >> text:Build box")).toBe(true);
  expect(app.accessibility("id:demo-host-filter-trigger")?.label).toBe("Filter: Build box");
  // The chosen row is checked and highlighted first; Down then Return picks the next one (the laptop).
  await app.press("id:demo-host-filter-trigger");
  await app.waitFor("id:demo-host-filter-item-buildbox");
  expect(app.accessibility("id:demo-host-filter-item-buildbox")?.selected).toBe(true);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("text:host: laptop");
  await app.waitUntil(() => !app.shows("id:demo-host-filter"));
  // Without the All hosts row; Escape closes it.
  await app.press("id:demo-host-filter-fixed");
  await app.waitFor("id:demo-host-fixed-item-local");
  expect(app.shows("id:demo-host-fixed-item-__all_hosts__")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:demo-host-fixed"));
});

test("dialog: element props built once; a popover in it takes Escape alone after a press inside; onDismiss once closed", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-dialog-open");
  await app.waitFor("id:demo-dialog-body");
  expect(app.texts()).toContain("builds: subtitle 1 · actions 1 · footer 1");
  await app.press("id:demo-dialog-options");
  await app.waitFor("id:demo-dialog-options-surface");
  await app.press("id:demo-display-remaining");
  await app.waitFor("text:Showing remaining");
  expect(app.shows("id:demo-dialog-options-surface")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:demo-dialog-options-surface"));
  expect(app.shows("id:demo-dialog-body")).toBe(true);
  expect(app.texts()).toContain("dismissed 0");
  expect(app.texts()).toContain("builds: subtitle 1 · actions 1 · footer 1");
  await app.keyboard.press("escape");
  await app.waitFor("text:dismissed 1");
  expect(app.shows("id:demo-dialog-body")).toBe(false);
  // Closed from inside (the footer's button), it reports once too.
  await app.press("id:demo-dialog-open");
  await app.waitFor("id:demo-dialog-done");
  await app.press("id:demo-dialog-done");
  await app.waitFor("text:dismissed 2");
});

test("panel dialog: 640 wide, 48 below the top; Escape is the content's, the backdrop closes it", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-panel-open");
  await app.waitFor("id:demo-panel");
  const panel = app.layout("id:demo-panel")!;
  expect(panel.width).toBe(640);
  expect(panel.y).toBe(48);
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(app.shows("id:demo-panel")).toBe(true);
  await app.press("id:demo-panel-backdrop");
  await app.waitFor("text:panel dismissed 1");
  expect(app.shows("id:demo-panel")).toBe(false);
});

test("Kbd color, UiText role, per-option select test ids", async () => {
  const app = await openGallery("hosts-kit");
  const muted = app.spanStyle("id:demo-kbd-muted >> text:⏎").color;
  const strong = app.spanStyle("id:demo-kbd-foreground >> text:⏎").color;
  expect(strong).not.toBe(muted);
  expect(strong).toBe(app.spanStyle("text:A heading").color);
  expect(app.accessibility("id:demo-role-header")?.role).toBe("header");
  await app.press("id:demo-option-select");
  await app.waitFor("id:demo-option-beta");
  await app.press("id:demo-option-beta");
  await app.waitFor("text:picked b");
});

test("menu maxHeight: the popup stops at it and its items scroll, the keys reach the last one", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-long-menu-trigger");
  await app.waitFor("id:demo-long-item-0");
  // 160 pt hold the 1 pt border, 4 pt padding and five 28 pt rows: the sixth is cut.
  expect(app.layout("id:demo-long-item-0")!.clipped).toBe(false);
  expect(app.layout("id:demo-long-item-4")!.clipped).toBe(false);
  expect(app.layout("id:demo-long-item-5")!.clipped).toBe(true);
  await app.keyboard.press("end");
  await app.waitUntil(() => app.layout("id:demo-long-item-29")?.clipped === false);
  expect(app.layout("id:demo-long-item-0")!.clipped).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("text:picked Folder 30");
});

test("menu maxWidth: the popup stops at it, a long label ends in an ellipsis, the trailing check stays whole", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-editor-menu-trigger");
  await app.waitFor("id:demo-editor-item-1");
  const short = app.layout("id:demo-editor-item-0")!;
  const long = app.layout("id:demo-editor-item-1")!;
  // 176 less the 1 pt border and the rows' 4 pt sides: the rows are 166 wide, the short one too (one column).
  expect(long.width).toBeLessThanOrEqual(176 - 2 - 8);
  expect(short.width).toBe(long.width);
  const label = app.layout("text:Zed Preview - Nightly Build Channel (a long editor name)")!;
  const check = app.layout("id:demo-editor-check")!;
  expect(label.x + label.width).toBeLessThanOrEqual(check.x);
  expect(check.clipped).toBe(false);
  expect(check.x + check.width).toBeLessThanOrEqual(long.x + long.width);
  await app.keyboard.press("escape");
});

test("popover closeOnEscape false: Escape is heard (onCancel), the popover stays", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-sticky-trigger");
  await app.waitFor("id:demo-sticky-surface");
  await app.keyboard.press("escape");
  await app.waitFor("text:cancels 1");
  await app.wait(300);
  expect(app.shows("id:demo-sticky-surface")).toBe(true);
  await app.press("id:demo-sticky-close");
  await gone(app, "id:demo-sticky-surface");
});

test("text field submitBehavior submit: return reports onSubmit and keeps the focus", async () => {
  const app = await openGallery("hosts-kit");
  await app.type("id:demo-find-field", "needle");
  await app.submit("id:demo-find-field");
  await app.submit("id:demo-find-field");
  await app.waitFor("text:submits 2 · blurs 0");
});

test("dialog search: the row sits under the title inside the header, typing filters without rebuilding it, Escape in it closes", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-search-dialog-open");
  await app.waitFor("id:demo-search-row");
  const title = app.layout("text:Keyboard shortcuts")!;
  const row = app.layout("id:demo-search-row")!;
  const list = app.layout("id:demo-search-list")!;
  expect(row.y).toBeGreaterThan(title.y + title.height);
  expect(list.y).toBeGreaterThanOrEqual(row.y + row.height);
  await app.type("id:demo-search-input", "set");
  await app.waitUntil(() => app.texts().includes("Open settings") && !app.texts().includes("New session"));
  // One more key lands in the same field: the search element is not built again as the query changes.
  await app.type("id:demo-search-input", "t");
  await app.waitUntil(() => app.texts().includes("Open settings"));
  expect(app.texts()).not.toContain("Toggle sidebar");
  // A focused input takes Escape before the dialog: the field's onEscape closes it in one press.
  await app.keyboard.press("escape");
  await gone(app, "id:demo-search-row");
});

test("lightbox gallery: the toolbar pages and stays shown under a resting pointer; i / n, arrow keys, Save image, notices", async () => {
  const app = await openGallery("lightbox-kit");
  await app.press("id:demo-lightbox-gallery");
  await app.waitFor("text:1 / 4");
  expect(app.shows("role:button[Previous image]")).toBe(false);
  await app.hover("id:attachment-lightbox");
  await app.press("role:button[Next image]");
  await app.waitFor("text:2 / 4");
  // The pointer has not moved since the press: the toolbar under it still shows and takes a second press.
  expect(app.viewStyle("id:attachment-lightbox-close")?.opacity).not.toBe(0);
  await app.press("role:button[Next image]");
  await app.waitFor("text:3 / 4");
  expect(shows(app, "Image is too large to open")).toBe(true);
  expect(app.shows("role:button[Save image]")).toBe(false);
  await app.keyboard.press("right");
  await app.waitFor("text:4 / 4");
  expect(app.shows("role:button[Next image]")).toBe(false);
  await app.press("role:button[Save image]");
  await app.waitFor("text:lightbox: page 4 · saves 1");
  await app.keyboard.press("left");
  await app.waitFor("text:3 / 4");
  await app.keyboard.press("escape");
  await app.waitFor("text:lightbox: closed · saves 1");
  expect(app.shows("id:attachment-lightbox-overlay")).toBe(false);
});

test("lightbox single: no pages or chevrons; the backdrop closes; a failed image shows its notice bare", async () => {
  const app = await openGallery("lightbox-kit");
  await app.press("id:demo-lightbox-single");
  await app.waitFor("id:demo-single-lightbox-image");
  expect(app.shows("id:demo-single-lightbox-page")).toBe(false);
  expect(app.shows("role:button[Next image]")).toBe(false);
  // The viewport covers the backdrop: a tap beside the image lands on its canvas (onPressOutsideContent).
  await app.press("id:demo-single-lightbox-canvas", { position: { x: 4, y: 4 } });
  await app.waitFor("text:lightbox: closed · saves 0");
  await app.press("id:demo-lightbox-failed");
  await app.waitFor("id:demo-single-lightbox-notice");
  expect(shows(app, "Couldn't load image")).toBe(true);
  expect(app.shows("id:demo-single-lightbox")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("text:lightbox: closed · saves 0");
});

test("revealTextRange: the range's lines land in the middle of the list's viewport, where scrolling to the row leaves them out", async () => {
  const app = await openGallery("lightbox-kit");
  const where = () => Number(/needle at (-?\d+)%/.exec(app.texts().find((t) => t.startsWith("needle at")) ?? "")?.[1] ?? NaN);
  await app.press("id:demo-reveal-row");
  await app.waitUntil(() => !Number.isNaN(where()));
  expect(where() < 0 || where() > 100).toBe(true);
  await app.press("id:demo-reveal-needle");
  await app.waitUntil(() => where() >= 40 && where() <= 60);
});

test("focus: Next focuses the next question's first checkbox (Tab, Space, Return); Back the checked radio (arrow keys)", async () => {
  const app = await openGallery("lightbox-kit");
  await app.press("id:demo-question-next");
  await app.waitFor("id:demo-topping-cheese");
  await app.keyboard.press("space");
  await app.keyboard.press("tab");
  await app.keyboard.press("space");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor("text:color Green · toppings Cheese, Olives, Basil");
  await app.press("id:demo-question-next");
  await app.waitFor("id:demo-color-green");
  await app.keyboard.press("down");
  await app.waitFor("text:color Blue · toppings Cheese, Olives, Basil");
});

test("menu contentTestID: the popup's content carries it; the arrow keys and Return still reach the items; picking closes it at once", async () => {
  const app = await openGallery("menus");
  await app.press("id:menu-trigger");
  await app.waitFor("id:menu-content");
  expect(app.shows("id:menu-content >> id:menu-new")).toBe(true);
  expect(app.shows("id:menu-content >> id:menu-delete")).toBe(true);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitFor("text:last: new · sort: recent · wrap: on");
  // The menu has no exit: it is gone in the same frame.
  expect(app.shows("id:menu-content")).toBe(false);
  await app.rightClick("id:ctx-area");
  await app.waitFor("id:ctx-menu-content");
  expect(app.shows("id:ctx-menu-content >> role:menuitem[Open]")).toBe(true);
});

test("host dot: Connecting is a 1.5 pt ring with no fill; online and offline are filled", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-host-filter-trigger");
  await app.waitFor("id:demo-host-filter-item-buildbox");
  expect(app.shows("id:demo-host-filter-item-buildbox >> id:host-status-dot-connecting")).toBe(true);
  expect(app.viewStyle("id:demo-host-filter-item-buildbox >> id:host-status-dot-connecting")?.backgroundColor ?? null).toBe(null);
  expect(app.viewStyle("id:demo-host-filter-item-local >> id:host-status-dot-online")?.backgroundColor ?? null).not.toBe(null);
  expect(app.viewStyle("id:demo-host-filter-item-laptop >> id:host-status-dot-offline")?.backgroundColor ?? null).not.toBe(null);
  await app.keyboard.press("escape");
});

test("form dialog: the failure above Cancel and Save, which share the width 12 apart; held open while pending", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-form-open");
  await app.waitFor("id:demo-form-submit");
  const cancel = app.layout("id:demo-form-cancel")!;
  const save = app.layout("id:demo-form-submit")!;
  expect(cancel.width).toBe(save.width);
  expect(cancel.y).toBe(save.y);
  expect(save.x - (cancel.x + cancel.width)).toBe(12);
  // Submitting an empty name fails: the failure shows above the actions as an alert.
  await app.press("id:demo-form-submit");
  await app.waitFor("text:A name is required.");
  expect(app.accessibility("id:demo-form-error")?.role).toBe("alert");
  expect(app.layout("id:demo-form-error")!.y).toBeLessThan(save.y);
  await app.type("id:demo-form-name", "Build box 2");
  await app.press("id:demo-form-submit");
  // Pending: the pending label, both actions off, Escape and Cancel leave it open.
  await app.waitFor("text:Saving...");
  expect(app.shows("id:demo-form-error")).toBe(false);
  expect(app.enabled("id:demo-form-submit")).toBe(false);
  expect(app.enabled("id:demo-form-cancel")).toBe(false);
  await app.keyboard.press("escape");
  expect(app.shows("id:demo-form")).toBe(true);
  await app.press("id:demo-form-finish");
  await app.waitFor("text:saved: Build box 2 · chosen: none");
  await gone(app, "id:demo-form");
  // Cancel closes it when nothing is pending.
  await app.press("id:demo-form-open");
  await app.waitFor("id:demo-form-cancel");
  await app.press("id:demo-form-cancel");
  await gone(app, "id:demo-form");
});

test("combobox popover without a trigger or an anchor: a 640 wide dialog, its search in the header, rows 8 in; Return picks", async () => {
  const app = await openGallery("hosts-kit");
  await app.press("id:demo-chooser-open");
  await app.waitFor("id:demo-chooser-search");
  expect(app.texts()).toContain("Choose a host");
  // The dialog's test id names its whole layer; the card is the close button's row's width.
  const search = app.layout("id:demo-chooser-search")!;
  const row = app.layout("id:demo-chooser-row-buildbox")!;
  const close = app.layout("id:demo-chooser-close")!;
  const cardLeft = (1200 - 640) / 2;
  expect(Math.round(row.x - cardLeft)).toBeGreaterThanOrEqual(8);
  expect(Math.round(row.x - cardLeft)).toBeLessThanOrEqual(9);
  expect(Math.round(cardLeft + 640 - (close.x + close.width))).toBeGreaterThanOrEqual(16);
  expect(search.y).toBeLessThan(row.y);
  expect(app.shows("id:demo-chooser-row-buildbox >> id:host-status-dot-connecting")).toBe(true);
  // Typing in the header's search filters the rows; Return picks the highlighted one.
  await app.type("id:demo-chooser-search", "lap");
  await app.waitUntil(() => !app.shows("id:demo-chooser-row-buildbox"));
  expect(app.shows("id:demo-chooser-row-laptop")).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("text:saved: none · chosen: laptop");
  await gone(app, "id:demo-chooser");
  // It opens again with an empty query, the chosen row checked.
  await app.press("id:demo-chooser-open");
  await app.waitFor("id:demo-chooser-row-buildbox");
  expect(app.accessibility("id:demo-chooser-row-laptop")?.selected).toBe(true);
  await app.keyboard.press("escape");
  await gone(app, "id:demo-chooser");
});

test("hover card: Escape closes it and it stays closed under the resting pointer until the pointer leaves and comes back", async () => {
  const app = await openGallery("overlays");
  await app.hover("id:hovercard-trigger");
  await app.waitFor("text:Shown on hover; closes after 100 ms.");
  await app.keyboard.press("escape");
  await gone(app, "text:Shown on hover; closes after 100 ms.");
  // The pointer rests on the trigger: it does not open a second time.
  await app.wait(800);
  expect(app.shows("text:Shown on hover; closes after 100 ms.")).toBe(false);
  await app.hover("id:hovercard-trigger");
  await app.wait(800);
  expect(app.shows("text:Shown on hover; closes after 100 ms.")).toBe(false);
  // Out and back in opens it again.
  await app.hover("id:popover-trigger");
  await app.wait(300);
  await app.hover("id:hovercard-trigger");
  await app.waitFor("text:Shown on hover; closes after 100 ms.");
});

test("combobox popover against an anchor: above it, start-aligned; a row's floating action never picks the row", async () => {
  const app = await openGallery("picker-kit");
  await app.press("id:anchored-combobox-button");
  await app.waitFor("id:anchored-combobox-option-mac");
  const button = app.layout("id:anchored-combobox-button")!;
  const row = app.layout("id:anchored-combobox-option-mac")!;
  const action = app.layout("id:anchored-combobox-settings-mac")!;
  // Above the button (placement top, 4 pt off), its start edge at the button's.
  expect(row.y + row.height).toBeLessThanOrEqual(button.y);
  // The action floats at the row's end: 34 pt wide, the row's height.
  expect(Math.round(action.width)).toBe(34);
  expect(Math.round(action.y)).toBe(Math.round(row.y));
  expect(Math.round(action.x + action.width)).toBe(Math.round(row.x + row.width));
  await app.press("id:anchored-combobox-settings-mac");
  await gone(app, "id:anchored-combobox-option-mac");
  expect(shows(app, "picked: settings:mac")).toBe(true);
  await app.press("id:anchored-combobox-button");
  await app.press("id:anchored-combobox-option-buildbox");
  await gone(app, "id:anchored-combobox-option-buildbox");
  expect(shows(app, "picked: buildbox")).toBe(true);
});
