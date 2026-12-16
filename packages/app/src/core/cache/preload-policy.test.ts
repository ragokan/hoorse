// Which hosts createCore preloads on each platform: phones all, desktops remote hosts only,
// the web none; the preload option overrides the platform default.
import { expect, test } from "nsh/test";
import { preloadsHost } from "./preload";

test("preloadsHost: phones preload every host, desktops remote hosts only, the web none", () => {
  for (const os of ["ios", "android"]) {
    expect([preloadsHost(os, "local"), preloadsHost(os, "remote")]).toEqual([true, true]);
  }
  for (const os of ["macos", "windows", "linux"]) {
    expect([preloadsHost(os, "local"), preloadsHost(os, "remote")]).toEqual([false, true]);
  }
  expect([preloadsHost("web", "local"), preloadsHost("web", "remote")]).toEqual([false, false]);
  expect(preloadsHost("macos", "local", true)).toBe(true);
  expect(preloadsHost("ios", "remote", false)).toBe(false);
});
