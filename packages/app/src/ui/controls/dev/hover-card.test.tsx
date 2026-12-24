// A hover card's trigger on the Mac (HoverCardEntry.tsx).
//   nsh test src/ui/controls/dev/hover-card.test.tsx
import { expect, open, test } from "nsh/test";

test("Tab goes from row to row: the hover card adds no stop of its own", async () => {
  using app = await open("./HoverCardEntry.tsx", { platform: "macos", width: 600, height: 400 });
  await app.waitFor("id:third");
  for (let row = 0; row < 3; row++) {
    await app.keyboard.press("tab");
    await app.keyboard.press("enter");
  }
  expect(app.texts("id:opened")).toEqual(["first second third"]);
});
