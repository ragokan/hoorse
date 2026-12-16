// The type floor: at default settings, every visible role stays within 2 px of its previous size (within
// 1 px for reading text), never above that size, and never below the previous smallest text role (13) less 1.
//   nsh test src/ui/appearance/font-floor.test.ts
import { expect, test } from "nsh/test";
import { textRole } from "../text";
import { DEFAULT_APPEARANCE_SETTINGS } from "./settings";
import { scaleFontSize } from "./theme";

type Input = "pointer" | "touch";
type Sizes = ReturnType<typeof scaleFontSize>;
interface Row {
  role: string;
  /** The earlier size at defaults, by input. */
  ref: Record<Input, number>;
  /** Reading text: chat body, names, titles, composer input/placeholder, menu and sheet rows. */
  reading?: boolean;
  size: (input: Input, sizes: Sizes) => number | undefined;
}

const step = (name: keyof Sizes) => (_input: Input, sizes: Sizes) => sizes[name] as number | undefined;
const heading = (name: "h1" | "h2" | "h3" | "h4") => (_input: Input, sizes: Sizes) => (sizes as unknown as Record<string, number | undefined>)[name];
const role = (name: "title" | "question" | "picker" | "section" | "meta") => (input: Input, sizes: Sizes) => {
  const size = textRole(name, input).size ?? "base";
  return sizes[size];
};

const ROWS: Row[] = [
  // Sidebar and drawer
  { role: "nav row", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "section label (SESSIONS)", ref: { pointer: 13, touch: 13 }, size: step("xs") },
  { role: "group header", ref: { pointer: 15, touch: 15 }, size: step("sm") },
  { role: "sidebar row title", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "folder / branch", ref: { pointer: 13, touch: 13 }, size: step("sm") },
  { role: "sidebar age", ref: { pointer: 13, touch: 13 }, size: (input, sizes) => (input === "touch" ? sizes.note : sizes.sm) },
  { role: "status pill", ref: { pointer: 13, touch: 13 }, size: step("xs") },
  { role: "usage pin window and figure", ref: { pointer: 13, touch: 13 }, size: step("xs") },
  { role: "host badge", ref: { pointer: 13, touch: 13 }, size: step("sm") },
  { role: "keycap (Kbd)", ref: { pointer: 13, touch: 13 }, size: step("2xs") },
  // Header
  { role: "header title (title role)", ref: { pointer: 15, touch: 17 }, reading: true, size: role("title") },
  { role: "header title over subtitle", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "header subtitle", ref: { pointer: 15, touch: 13 }, size: step("note") },
  // Chat and Markdown
  { role: "chat body / list / quote / table", ref: { pointer: 16, touch: 16 }, reading: true, size: step("content") },
  { role: "markdown h1", ref: { pointer: 26, touch: 26 }, reading: true, size: heading("h1") },
  { role: "markdown h2", ref: { pointer: 22, touch: 22 }, reading: true, size: heading("h2") },
  { role: "markdown h3", ref: { pointer: 19, touch: 19 }, reading: true, size: heading("h3") },
  // h4 is held 2 pt below its earlier size, not 1: the user asked for every reply heading 1 pt smaller (16 at the 15.5 default).
  { role: "markdown h4", ref: { pointer: 18, touch: 18 }, size: heading("h4") },
  { role: "markdown h5 / h6", ref: { pointer: 16, touch: 16 }, reading: true, size: step("content") },
  { role: "inline / block code", ref: { pointer: 15, touch: 15 }, size: step("code") },
  { role: "tool row title / group summary", ref: { pointer: 15, touch: 15 }, size: step("compact") },
  { role: "tool mono target", ref: { pointer: 15, touch: 15 }, size: (input, sizes) => Math.min(sizes.code, sizes.compact) },
  { role: "turn footer / permission counts", ref: { pointer: 13, touch: 13 }, size: step("meta") },
  { role: "file chip kind", ref: { pointer: 13, touch: 13 }, size: step("xs") },
  { role: "file chip name", ref: { pointer: 15, touch: 15 }, size: step("note") },
  { role: "task list row", ref: { pointer: 15, touch: 15 }, size: (input, sizes) => (input === "touch" ? sizes.note : sizes.compact) },
  // Cards
  { role: "permission title / description / scope", ref: { pointer: 15, touch: 15 }, size: step("base") },
  { role: "permission question", ref: { pointer: 15, touch: 15 }, size: step("compact") },
  { role: "permission action button", ref: { pointer: 15, touch: 15 }, size: step("compact") },
  { role: "question card question", ref: { pointer: 15, touch: 15 }, reading: true, size: role("question") },
  { role: "question option / hint", ref: { pointer: 15, touch: 15 }, size: step("base") },
  { role: "question status", ref: { pointer: 13, touch: 13 }, size: step("sm") },
  { role: "question answer text", ref: { pointer: 16, touch: 16 }, reading: true, size: step("content") },
  // Composer
  { role: "composer input / placeholder", ref: { pointer: 16, touch: 16 }, reading: true, size: step("content") },
  { role: "composer picker chip (model / thinking / mode)", ref: { pointer: 15, touch: 15 }, size: role("picker") },
  { role: "composer focus hint", ref: { pointer: 13, touch: 13 }, size: step("xs") },
  { role: "track pill", ref: { pointer: 13, touch: 13 }, size: step("sm") },
  // Menus, sheets, settings, history, pickers, new session, toasts
  { role: "menu / sheet row", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "tool call sheet title / summary", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "phone model sheet title", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "toast", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "model picker row / heading", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "model picker id / tag / section", ref: { pointer: 13, touch: 13 }, size: step("sm") },
  { role: "settings section label", ref: { pointer: 13, touch: 13 }, size: step("xs") },
  { role: "settings row label / value", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "settings hint", ref: { pointer: 13, touch: 13 }, size: step("sm") },
  { role: "settings preview content", ref: { pointer: 16, touch: 16 }, reading: true, size: step("content") },
  { role: "settings page title", ref: { pointer: 28, touch: 28 }, reading: true, size: step("4xl") },
  { role: "history row title / meta", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "new session title", ref: { pointer: 21, touch: 21 }, reading: true, size: step("2xl") },
  { role: "new session field value", ref: { pointer: 15, touch: 15 }, reading: true, size: step("base") },
  { role: "machine page title", ref: { pointer: 24, touch: 24 }, reading: true, size: step("3xl") },
  { role: "automation detail title", ref: { pointer: 17, touch: 17 }, reading: true, size: step("lg") },
  { role: "side chat error", ref: { pointer: 13, touch: 13 }, size: step("sm") },
  { role: "placeholder role", ref: { pointer: 15, touch: 15 }, size: step("base") },
  { role: "meta role", ref: { pointer: 13, touch: 13 }, size: role("meta") },
  { role: "section role", ref: { pointer: 13, touch: 13 }, size: role("section") },
];

for (const input of ["pointer", "touch"] as const) {
  test(input + ": every role stays within 2 px of 0.9.0 (1 px reading), never above it, and >= 12", () => {
    const defaults = DEFAULT_APPEARANCE_SETTINGS[input];
    const sizes = scaleFontSize(defaults.uiBaseFontSize, defaults.contentFontSize, defaults.codeFontSize, input);
    for (const row of ROWS) {
      const after = row.size(input, sizes);
      const ref = row.ref[input];
      const floor = Math.max(row.reading ? ref - 1 : ref - 2, 12);
      if (after === undefined || after < floor || after > ref || after < 12) {
        throw new Error(input + " " + row.role + ": " + after + " is outside 0.9.0's " + ref + " (floor " + floor + ", ceiling " + ref + ", absolute floor 12)");
      }
      expect(after).toBeGreaterThanOrEqual(floor);
      expect(after).toBeLessThanOrEqual(ref);
      expect(after).toBeGreaterThanOrEqual(12);
    }
  });
}
