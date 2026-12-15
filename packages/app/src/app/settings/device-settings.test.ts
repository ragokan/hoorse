// Loading device settings.
//   nsh test src/app/settings/device-settings.test.ts
// A load is idempotent, so this file's one load is the stored record's; a fresh install's load is in
// device-settings.fresh.test.ts, which runs on its own engine.
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { readJson, STORAGE_KEYS, writeJson } from "../storage";
import { deviceSettings, loadDeviceSettings, parseDeviceSettings } from "./device-settings";

const SIDEBAR_KEYS = ["workspaceTitleSource", "sidebarWorkspaceTrailing", "sidebarRowItems"];
const GENERAL_KEYS = ["sendBehavior", "sendShortcut", "autoExpandReasoning", "chatDisplay", "chatOutlineEnabled"];

test("loading retired keys keeps Usage in memory without rewriting the saved record", async () => {
  const saved = JSON.stringify({
    workspaceTitleSource: "branch",
    sidebarWorkspaceTrailing: "diff",
    sidebarRowItems: { branch: false, project: false, host: false },
    sendBehavior: "queue",
    chatDisplay: "full",
    usage: { displayAs: "remaining", pins: null, serverId: "srv" },
  });
  await Storage.setItem(STORAGE_KEYS.deviceSettings, saved);
  await loadDeviceSettings();
  expect(await Storage.getItem(STORAGE_KEYS.deviceSettings)).toBe(saved);
  expect(deviceSettings().usage).toEqual({ displayAs: "remaining", pins: null, serverId: "srv" });
});

// The sidebar's display keys and General's send, reasoning, chat display and outline settings were removed: a saved
// value of them reads as nothing.
test("parsing reads none of the removed keys: the settings have no such fields", () => {
  const parsed = parseDeviceSettings({
    ...Object.fromEntries([...SIDEBAR_KEYS, ...GENERAL_KEYS].map((key) => [key, "x"])),
    usage: { displayAs: "remaining" },
  });
  for (const key of [...SIDEBAR_KEYS, ...GENERAL_KEYS]) expect(key in parsed).toBe(false);
  expect(parsed.usage.displayAs).toBe("remaining");
});

test("writeJson saves the value it was given, and later writes land after earlier ones", async () => {
  const key = "@hoorse:test:write-order";
  const value = { step: 1 };
  const saved = writeJson(key, value);
  value.step = 2;
  await saved;
  expect(await readJson(key)).toEqual({ step: 1 });
  await writeJson(key, { step: 3 });
  await writeJson(key, { step: 4 });
  expect(await readJson(key)).toEqual({ step: 4 });
  // Saves issued without waiting still land in call order.
  writeJson(key, { step: 5 });
  writeJson(key, { step: 6 });
  await writeJson(key, { step: 7 });
  expect(await readJson(key)).toEqual({ step: 7 });
});
