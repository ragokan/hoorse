import { expect, test } from "bun:test";
import { APP, configFor } from "./knip";

const text = `{
  // comments are allowed in knip.json
  "ignoreBinaries": ["nsh"],
  "workspaces": {
    ".": { "entry": ["scripts/**"] },
    /* the NSH app */
    "${APP}": { "entry": ["App.tsx"] },
    "packages/server": {}
  }
}`;

test("without the app's generated types knip reads the root workspaces only", () => {
  const config = configFor(text, false);
  if (!config) throw new Error("expected a config without the app");
  expect(Object.keys(config.workspaces)).toEqual([".", "packages/server"]);
  expect(config.ignore).toEqual(["packages/app/**"]);
  expect(config.ignoreBinaries).toEqual([]);
});

test("with them, or when knip.json has no app workspace, knip.json is used as it is", () => {
  expect(configFor(text, true)).toBeUndefined();
  expect(configFor('{ "workspaces": { ".": {} } }', false)).toBeUndefined();
});
