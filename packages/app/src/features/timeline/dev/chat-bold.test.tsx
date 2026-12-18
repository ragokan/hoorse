// The stream's strong text draws 500 on every platform; headings and table headers draw 550; code in them keeps
// the code face's bold 600. Bold UI text and a lifted semibold draw 550; mono bold stays 600.
//   nsh test src/features/timeline/dev/chat-bold.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./HeavierBoldEntry.tsx";

for (const platform of ["macos", "ios", "android"] as const) {
  test(`${platform}: strong text draws 500, headings and table headers 550; code in them draws 600; nothing draws over its max`, async () => {
    const app = await open(ENTRY, {
      platform,
      width: platform === "android" ? 384 : 1100,
      height: 1100,
      colorScheme: "dark",
    });
    await app.waitFor("text:Header cell");
    const weight = (text: string) => app.spanStyle(`text:${text} >> nth=0`).fontWeight;
    const strong = [
      ["strong text", "bold text"],
      ["a quote's strong", "quoted bold"],
      ["a list's strong", "list bold"],
      ["an alert's strong", "alert bold"],
    ] as const;
    for (const [what, text] of strong) expect([what, weight(text)]).toEqual([what, 500]);
    const bold = [
      ["a heading", "Heading one"],
      ["a setext heading", "Setext heading"],
      ["a table header", "Header cell"],
      ["a bold UI text", "Bold UI text"],
      ["a semibold UI text, lifted", "Semibold UI text"],
    ] as const;
    for (const [what, text] of bold) expect([what, weight(text)]).toEqual([what, 550]);
    const codeBold = [
      ["a heading's code", "heading code"],
      ["a table header's code", "Header code"],
      ["code inside bold", "bold code"],
      ["a mono bold UI text", "Mono bold UI text"],
    ] as const;
    for (const [what, text] of codeBold) expect([what, weight(text)]).toEqual([what, 600]);
    // Lighter text keeps its new weights: the body's book (400) and the table's body cell.
    expect(weight("Plain body text")).toBe(400);
    expect(weight("Body cell")).toBe(400);
    app.dispose();
  });
}
