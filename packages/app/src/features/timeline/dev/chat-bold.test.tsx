// The stream's bold draws 550 and nothing draws over 550: strong text, a heading and a table header; code in them keeps
// the code face's bold 600. Bold UI text and a lifted semibold draw 550; mono bold stays 600. Phones draw text 50 heavier
// (the phone idiom, 600 at most; code is unchanged), so the Android bold is 600 and the body 450.
//   nsh test src/features/timeline/dev/chat-bold.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./HeavierBoldEntry.tsx";

for (const platform of ["macos", "android"] as const) {
  const w = (mac: number) => (platform === "android" ? mac + 50 : mac);
  test(`${platform}: text bold, headings and table headers draw ${w(550)}; code in them draws 600; nothing draws over its max`, async () => {
    const app = await open(ENTRY, {
      platform,
      width: platform === "android" ? 384 : 1100,
      height: 1100,
      colorScheme: "dark",
    });
    await app.waitFor("text:Header cell");
    const weight = (text: string) => app.spanStyle(`text:${text} >> nth=0`).fontWeight;
    const bold = [
      ["strong text", "bold text"],
      ["a heading", "Heading one"],
      ["a setext heading", "Setext heading"],
      ["a table header", "Header cell"],
      ["a quote's bold", "quoted bold"],
      ["a list's bold", "list bold"],
      ["a bold UI text", "Bold UI text"],
      ["a semibold UI text, lifted", "Semibold UI text"],
    ] as const;
    for (const [what, text] of bold) expect([what, weight(text)]).toEqual([what, w(550)]);
    const codeBold = [
      ["a heading's code", "heading code"],
      ["a table header's code", "Header code"],
      ["code inside bold", "bold code"],
      ["a mono bold UI text", "Mono bold UI text"],
    ] as const;
    for (const [what, text] of codeBold) expect([what, weight(text)]).toEqual([what, 600]);
    // Lighter text keeps its new weights: the body's book (400) and the table's body cell.
    expect(weight("Plain body text")).toBe(w(400));
    expect(weight("Body cell")).toBe(w(400));
    app.dispose();
  });
}
