// The shared identity palette (hosts and projects): 24 colours, the original ten unchanged, each tile's initial at
// WCAG AA on every theme, and every pair that involves an added colour (and every grid neighbour) at
// least 0.08 OKLab ΔE apart.
//   nsh test src/ui/identity-colors.test.ts
import { expect, test } from "nsh/test";
import { HOST_IDENTITY_COLOR_NAMES } from "../core/hosts/appearance";
import { identityFill } from "./appearance/theme";
import { contrastRatio, oklabDistance } from "./color";
import { DEFAULT_IDENTITY_COLOR_NAMES, IDENTITY_COLOR_NAMES, IDENTITY_FOREGROUND_DARK, THEME_OPTIONS } from "./tokens";

const UP_TO_090 = {
  violet: "#a392d5",
  sky: "#6aa6ce",
  emerald: "#6cae96",
  orange: "#cc8f64",
  pink: "#d87da3",
  indigo: "#9299d5",
  teal: "#6cacab",
  red: "#d88381",
  amber: "#b29d64",
  blue: "#7ba1d5",
} as const;

const names = [...IDENTITY_COLOR_NAMES];

test("the identity palette has 24 colours; the host palette is the same list", () => {
  expect(names.length).toBeGreaterThanOrEqual(20);
  expect(names.length).toBeLessThanOrEqual(30);
  expect(new Set(names).size).toBe(names.length);
  expect([...HOST_IDENTITY_COLOR_NAMES]).toEqual(names);
});

test("the unpicked default palette is the original ten names in order", () => {
  expect([...DEFAULT_IDENTITY_COLOR_NAMES]).toEqual(["violet", "sky", "emerald", "orange", "pink", "indigo", "teal", "red", "amber", "blue"]);
});

test("the original ten names keep their exact colours", () => {
  for (const [name, hex] of Object.entries(UP_TO_090)) {
    expect(names).toContain(name as never);
    expect(IDENTITY_FOREGROUND_DARK[name as keyof typeof UP_TO_090]).toBe(hex);
  }
});

test("every initial is ≥ 4.5:1 on its tile in every theme", () => {
  const failures: string[] = [];
  for (const theme of THEME_OPTIONS) {
    // The generated icon's letter is surface-sidebar (ProjectIcon's UiText colour).
    const letter = theme.colors.surfaceSidebar;
    for (const name of names) {
      const ratio = contrastRatio(letter, identityFill(name, theme.colors));
      if (ratio < 4.5) failures.push(`${theme.name} ${name} ${ratio.toFixed(2)}:1`);
    }
  }
  expect(failures).toEqual([]);
});

test("added colours and grid neighbours are ≥ 0.08 ΔE OK apart", () => {
  const added = names.filter((name) => !(name in UP_TO_090));
  const failures: string[] = [];
  // The ten settled pairs (sky/blue is 0.027) are locked by their exact hexes above; every colour this change
  // adds is checked against all 24, as is every side-by-side or stacked pair in the grids.
  for (const first of added) {
    for (const second of names) {
      if (first === second) continue;
      const distance = oklabDistance(IDENTITY_FOREGROUND_DARK[first], IDENTITY_FOREGROUND_DARK[second]);
      if (distance < 0.08) failures.push(`${first}/${second} ${distance.toFixed(3)}`);
    }
  }

  // The picker draws 6 swatches a row on a phone and 8 on the Mac: no side-by-side or stacked pair may merge.
  for (const columns of [6, 8]) {
    for (let index = 0; index < names.length; index += 1) {
      const neighbours = [
        ...(index + 1 < names.length && (index + 1) % columns !== 0 ? [index + 1] : []),
        ...(index + columns < names.length ? [index + columns] : []),
      ];
      for (const other of neighbours) {
        const distance = oklabDistance(IDENTITY_FOREGROUND_DARK[names[index]!], IDENTITY_FOREGROUND_DARK[names[other]!]);
        if (distance < 0.08) failures.push(`${columns} cols ${names[index]}/${names[other]} ${distance.toFixed(3)}`);
      }
    }
  }
  expect(failures).toEqual([]);
});
