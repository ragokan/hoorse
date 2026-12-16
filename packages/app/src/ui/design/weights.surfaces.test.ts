// The code surfaces whose weight is a class on a native view: the DiffView's `content` part follows the offset.
// (A headless run draws no DiffView text, so the class it is handed is what is checked.)
//   nsh test src/ui/design/weights.surfaces.test.ts
import { expect, test } from "nsh/test";
import { codeFontStyle, updateAppearance } from "../appearance";
import { diffViewClasses } from "../../features/timeline/rows/diff-viewer";

test("the DiffView's content weight is the code face's at the offset: 400 at 0, 350 at −50 and 500 at +100 for the default stack", () => {
  const seen: Record<number, string> = {};
  for (const offset of [-100, -50, 0, 50, 100]) {
    updateAppearance({ fontWeightOffset: offset });
    seen[offset] = diffViewClasses().content;
    expect(codeFontStyle().fontWeight).toBe(seen[offset]!.slice(6, -1));
  }
  expect(seen).toEqual({ [-100]: "font-[300]", [-50]: "font-[350]", 0: "font-[400]", 50: "font-[450]", 100: "font-[500]" });
  updateAppearance({ fontWeightOffset: 0 });
});
