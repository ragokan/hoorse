// The application menu, with NSH roles.
// Items whose role or webContents call has no NSH counterpart are left out (README, NSH gaps):
// View › Zoom In / Zoom Out / Actual Size / Force Reload / Toggle Developer Tools. Services needs
// no item here: NSH's macOS host puts a Services submenu into the app menu itself (its chrome adds
// one above Hide and makes it AppKit's services menu), as every AppKit app has it.
import { computed, effect } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { desktopWindows } from "./windowless";
import { APP_NAME } from "../constants";
import { action, runAction, shortcutOf } from "../actions/registry";
import { overlayAllowsShortcut } from "../input/overlay-keys";

/** A menu item that runs an action, with the action's first keystroke as its shortcut. */
export function actionMenuItem(id: string, label?: string): MenuItem {
  const a = action(id);
  // No key equivalent for a key an open overlay owns (the menu would take it from the overlay, as
  // the keymap would).
  const stroke = shortcutOf(id).find((k) => !k.includes(" ") && overlayAllowsShortcut(id, k));
  return {
    label: label ?? a?.title ?? id,
    shortcut: stroke,
    disabled: !a || !a.enabled(),
    onSelect: () => void runAction(id, { source: "menu" }),
  };
}

export function applicationMenuTemplate(): MenuItem[] {
  return [
    {
      label: APP_NAME,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      // The desktop View order with its omitted items collapsed: Reload (after the zoom group and
      // its separator), then the separator before Full Screen.
      submenu: [actionMenuItem("app.reload", "Reload"), { type: "separator" }, { role: "toggleFullScreen" }],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, actionMenuItem("window.bringAllToFront", "Bring All to Front")],
    },
  ];
}

/**
 * The menu as it changes. Every chat switch and overlay registers actions of its own, which leaves these items as they
 * are, and AppKit builds the whole bar again for each menu it is given. A press runs its action by id, so an equal menu
 * stays right.
 */
export const applicationMenu = () =>
  computed(applicationMenuTemplate, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });

/** Sets the application menu and keeps it current (call inside a component). */
export function ApplicationMenu() {
  // A browser, iOS and Android have no application menu (nsh/desktop's `isAvailable` is false there).
  if (!desktopWindows) return <></>;
  const menu = applicationMenu();
  effect(() => Menu.setApplicationMenu(menu()));
  return <></>;
}