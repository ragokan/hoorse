// The code surfaces whose weight is a class on a native view: the DiffView's `content` part keeps the code face's weight.
// (A headless run draws no DiffView text, so the class it is handed is what is checked.)
//   nsh test src/ui/design/weights.surfaces.test.ts
import { expect, test } from "nsh/test";
import { codeFontStyle } from "../appearance";
import { diffViewClasses } from "../../features/timeline/rows/diff-viewer";

test("the DiffView's content weight is the code face's: 400 for the default stack, unchanged by the lighter text weights", () => {
  expect(diffViewClasses().content).toBe("font-[400]");
  expect(codeFontStyle().fontWeight).toBe("400");
});
