// The settings list a build registers: its device pages in its order, no Host group, and any other route opens its first page.
import { expect, test } from "nsh/test";
import { settingsPage, type SettingsPage } from "../../../app";
import {
  defaultSettingsPageId,
  devicePagesInOrder,
  hostGroupListed,
  pageListed,
  registerSettingsNavigation,
  settingsRoutePage,
} from "../../../features/settings/navigation";

const logs: SettingsPage = { id: "logs", label: "Logs", icon: "scroll-text", scope: "device", keywords: [] };

test("a registered list shows its device pages in its order, with no Host group; other routes open its first page", () => {
  expect(hostGroupListed()).toBe(true);
  expect(settingsRoutePage("", undefined)).toBe("hosts");
  expect(pageListed(logs)).toBe(true);
  const stop = registerSettingsNavigation({ hostGroup: false, devicePages: () => ["about", "appearance"] });
  try {
    expect(hostGroupListed()).toBe(false);
    expect(devicePagesInOrder().map((page) => page.id)).toEqual(["about", "appearance"]);
    expect(defaultSettingsPageId()).toBe("about");
    expect(settingsRoutePage("", undefined)).toBe("about");
    expect(settingsRoutePage("logs", undefined)).toBe("about");
    expect(settingsRoutePage("appearance", undefined)).toBe("appearance");
    expect(pageListed(logs)).toBe(false);
    expect(pageListed(settingsPage("about")!)).toBe(true);
  } finally {
    stop();
  }
  expect(hostGroupListed()).toBe(true);
  expect(pageListed(logs)).toBe(true);
  expect(settingsRoutePage("", undefined)).toBe("hosts");
});