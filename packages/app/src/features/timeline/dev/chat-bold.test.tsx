// The stream's bold draws 600 at the default Font weight and never heavier: strong text, a heading, a table header and
// inline code inside them (the Markdown page), and a UI text's bold (the stream's lift stops at 600), on the Mac and
// Android, at 0, +50 and +100. Lighter text still moves with the offset.
//   nsh test src/features/timeline/dev/chat-bold.test.tsx
import { expect, open, test } from "nsh/test";
import { APP_SETTINGS_KEY } from "../../../ui/appearance/settings";

const ENTRY = "./HeavierBoldEntry.tsx";

for (const platform of ["macos", "android"] as const) {
  for (const offset of [0, 50, 100]) {
    test(`${platform} at ${offset}: bold, headings, table headers and code in them draw 600; nothing draws over 600`, async () => {
      const app = await open(ENTRY, {
        platform,
        width: platform === "android" ? 384 : 1100,
        height: 1100,
        colorScheme: "dark",
        storage: offset === 0 ? {} : { [APP_SETTINGS_KEY]: JSON.stringify({ fontWeightOffset: offset }) },
      });
      await app.waitFor("text:Header cell");
      const weight = (text: string) => app.spanStyle(`text:${text} >> nth=0`).fontWeight;
      const bold = [
        ["strong text", "bold text"],
        ["a heading", "Heading one"],
        ["a heading's code", "heading code"],
        ["a setext heading", "Setext heading"],
        ["a table header", "Header cell"],
        ["a table header's code", "Header code"],
        ["code inside bold", "bold code"],
        ["a quote's bold", "quoted bold"],
        ["a list's bold", "list bold"],
        ["a bold UI text", "Bold UI text"],
        ["a semibold UI text, lifted", "Semibold UI text"],
        ["a mono bold UI text", "Mono bold UI text"],
      ] as const;
      for (const [what, text] of bold) expect([what, weight(text)]).toEqual([what, 600]);
      // Lighter text moves with the offset: the body's book (450) and the table's body cell.
      expect(weight("Plain body text")).toBe(Math.min(600, 450 + offset));
      expect(weight("Body cell")).toBe(Math.min(600, 450 + offset));
      app.dispose();
    });
  }
}
