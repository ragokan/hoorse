// The application menu template (src/app/window/menu.tsx): no File menu (one window), Window › Bring All to
// Front after Minimize/Zoom, enabled by the shell's bring-all action and
// bringing a closed window back.
// Zoom In/Out/Actual Size stay out: NSH has no content-zoom API to drive them (README, NSH gaps).
//   nsh test -j 1 src/app/window/menu.test.ts
import { effect } from "nsh";
import type { MenuItem } from "nsh/desktop";
import { expect, test } from "nsh/test";
import { action, registerAction, runAction } from "../actions/registry";
import { registerShellActions } from "../actions/shell-actions";
import { APP_NAME } from "../constants";
import { mainWindowOpen, setMainWindowOpen } from "./AppWindow";
import { applicationMenu, applicationMenuTemplate } from "./menu";

const present = (items: readonly (MenuItem | null | undefined | false)[]): MenuItem[] =>
  items.filter((item): item is MenuItem => !!item);

/** A menu item's shown name: its label, its role's, or "separator". */
const labelOf = (item: MenuItem): string => ("type" in item ? item.type : (item.label ?? item.role ?? ""));

function submenu(label: string): MenuItem[] {
  const menu = present(applicationMenuTemplate()).find((item) => "label" in item && item.label === label);
  if (!menu || !("submenu" in menu) || !menu.submenu) throw new Error(`no ${label} submenu`);
  return present(menu.submenu);
}

test("Window ends with Bring All to Front, after a separator", () => {
  const items = submenu("Window");
  expect(items.map(labelOf)).toEqual(["minimize", "zoom", "separator", "Bring All to Front"]);
  const bringAll = items[3]!;
  expect("onSelect" in bringAll && typeof bringAll.onSelect).toBe("function");
});

test("there is no New Window: no File menu and no window.new action", () => {
  const restore = registerShellActions();
  try {
    const labels = present(applicationMenuTemplate()).map((item) => ("label" in item ? item.label : labelOf(item)));
    expect(labels).toEqual([APP_NAME, "Edit", "View", "Window"]);
    expect(action("window.new")).toBeUndefined();
  } finally {
    restore();
  }
});

test("Bring All to Front brings a closed window back", async () => {
  const restore = registerShellActions();
  setMainWindowOpen(false);
  try {
    await runAction("window.bringAllToFront");
    expect(mainWindowOpen()).toBe(true);
  } finally {
    restore();
  }
});

test("the Bring All to Front item is enabled by its shell action", () => {
  const restore = registerShellActions();
  try {
    const items = submenu("Window");
    const bringAll = items[items.length - 1]!;
    expect("disabled" in bringAll ? bringAll.disabled : undefined).toBe(false);
  } finally {
    restore();
  }
});

test("the menu bar is set again when one of its items changes, not when a screen registers its actions", () => {
  const menu = applicationMenu();
  let sets = 0;
  effect(() => {
    menu();
    sets += 1;
  });
  for (let i = 0; i < 5; i++) registerAction({ id: `menu-test.${i}`, run: () => {} })();
  expect(sets).toBe(1);
  const restore = registerShellActions();
  expect(sets).toBeGreaterThan(1);
  restore();
});

test("View keeps Reload and Toggle Full Screen, with no zoom items", () => {
  const labels = submenu("View").map(labelOf);
  expect(labels).toEqual(["Reload", "separator", "toggleFullScreen"]);
});
