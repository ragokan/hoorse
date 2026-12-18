// The 44 pt (`md`) buttons' labels, a dialog's and a sheet's actions, draw 50 lighter than the smaller buttons': Cancel
// (secondary) at book, Send (the primary) at semibold. The user's Font weight step still applies on top.
//   nsh test src/ui/controls/dev/button-weight.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./ButtonWeightEntry.tsx";

test("a dialog's Cancel and Send draw at 400 and 500, the small buttons at 450 and 550, all +50 at the +50 step", async () => {
  using app = await open(ENTRY, { platform: "macos", width: 900, height: 700 });
  await app.waitFor("id:dialog-send");
  const weights = () =>
    ["dialog-cancel >> text:Cancel", "dialog-send >> text:Send", "small-secondary >> text:Refresh", "small-primary >> text:Save"].map(
      (selector) => Number(app.spanStyle(`id:${selector}`).fontWeight),
    );
  expect(weights()).toEqual([400, 500, 450, 550]);
  await app.press("id:offset-plus50");
  await app.waitUntil(() => weights()[0] === 450);
  expect(weights()).toEqual([450, 550, 500, 600]);
});
