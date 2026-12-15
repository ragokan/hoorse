// Loading device settings on a fresh install: the defaults, and nothing written for them.
//   nsh test src/app/settings/device-settings.fresh.test.ts
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { STORAGE_KEYS } from "../storage";
import { deviceSettings, loadDeviceSettings } from "./device-settings";

test("a fresh install reads the defaults and writes nothing", async () => {
  await Storage.clear();
  await loadDeviceSettings();
  expect(deviceSettings().usage).toEqual({ displayAs: "used", pins: null, serverId: null });
  expect(await Storage.getItem(STORAGE_KEYS.deviceSettings)).toBe(null);
});
