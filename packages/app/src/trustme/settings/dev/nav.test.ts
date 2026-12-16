// The settings list a build registers: its device pages in its order, no Host group, and any other route opens its first page.
import { expect, test } from "nsh/test";
import { settingsPage, type SettingsPage } from "../../../app";
import {
  defaultSettingsPageId,
  devicePagesInOrder,
  hostGroupListed,
  pageListed,
  registerSettingsNavigation,
  settingsRouteView,
} from "../../../features/settings/navigation";
import { TRUSTME_DEVICE_PAGES, trustmeSettingsNav } from "../nav";

const logs: SettingsPage = { id: "logs", label: "Logs", icon: "scroll-text", scope: "device", keywords: [] };

test("a registered list shows its device pages in its order, with no Host group; other routes open its first page", () => {
  expect(hostGroupListed()).toBe(true);
  expect(settingsRouteView("", undefined)).toEqual({ page: "hosts" });
  expect(settingsRouteView("hosts", "host_1")).toEqual({ page: "hosts", hostId: "host_1" });
  expect(pageListed(logs)).toBe(true);
  const stop = registerSettingsNavigation({ hostGroup: false, devicePages: () => ["about", "appearance"] });
  try {
    expect(hostGroupListed()).toBe(false);
    expect(devicePagesInOrder().map((page) => page.id)).toEqual(["about", "appearance"]);
    expect(defaultSettingsPageId()).toBe("about");
    expect(settingsRouteView("", undefined)).toEqual({ page: "about" });
    expect(settingsRouteView("logs", undefined)).toEqual({ page: "about" });
    expect(settingsRouteView("appearance", undefined)).toEqual({ page: "appearance" });
    // A host's page (Hoorse's Saved hosts › host, or a Host group page) while the Host group is not listed.
    expect(settingsRouteView("hosts", "host_1")).toEqual({ page: "about" });
    expect(settingsRouteView("models", "host_1")).toEqual({ page: "about" });
    expect(pageListed(logs)).toBe(false);
    expect(pageListed(settingsPage("about")!)).toBe(true);
  } finally {
    stop();
  }
  expect(hostGroupListed()).toBe(true);
  expect(pageListed(logs)).toBe(true);
  expect(settingsRouteView("", undefined)).toEqual({ page: "hosts" });
});

test("Trustme lists Devices on every platform, never Saved hosts, and Hoorse's default page lands on Profile", () => {
  expect(TRUSTME_DEVICE_PAGES).toEqual(["profile", "appearance", "providers", "notifications", "archived", "devices", "about"]);
  const stop = registerSettingsNavigation(trustmeSettingsNav);
  try {
    expect(hostGroupListed()).toBe(false);
    expect(trustmeSettingsNav.devicePages()).toContain("devices");
    expect(trustmeSettingsNav.devicePages()).not.toContain("hosts");
    expect(settingsRouteView("", undefined)).toEqual({ page: "profile" });
    expect(settingsRouteView("hosts", undefined)).toEqual({ page: "profile" });
    expect(settingsRouteView("hosts", "host_1")).toEqual({ page: "profile" });
    expect(settingsRouteView("devices", undefined)).toEqual({ page: "devices" });
  } finally {
    stop();
  }
});