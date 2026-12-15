import { expect, test } from "nsh/test";
import { fileIconName } from "./FileIcon";
import { ICON_ASSETS, LUCIDE_ICON_NAMES } from "./registry";

// The Machine page names runtimes as files (machine/apps.tsx `runtimeIcons`): each has its own icon.
test("runtime names resolve to their icons", () => {
  const expected: Record<string, string> = {
    "runtime.bun": "bun",
    "runtime.node": "nodejs",
    "runtime.deno": "deno",
    "runtime.py": "python",
    "runtime.rb": "ruby",
    "runtime.go": "go",
    "runtime.java": "java",
    "runtime.dockerfile": "docker",
    "runtime.rs": "rust",
    "runtime.php": "php",
    "runtime.swift": "swift",
  };
  for (const [file, icon] of Object.entries(expected)) expect(fileIconName(file)).toBe(icon);
  expect(fileIconName("runtime.unknown")).toBe("_default");
});

test("every lucide name has its asset, in the generator's sorted order", () => {
  expect(LUCIDE_ICON_NAMES.length).toBe(107);
  expect([...LUCIDE_ICON_NAMES]).toEqual([...LUCIDE_ICON_NAMES].sort());
  for (const name of LUCIDE_ICON_NAMES) expect(`${name}: ${ICON_ASSETS[name] !== undefined}`).toBe(`${name}: true`);
});
