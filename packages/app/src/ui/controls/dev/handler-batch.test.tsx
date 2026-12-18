// NSH runs the effects of an event handler once, after it, for a view's or an input's event (0.10) and for an
// nsh/base component's event such as a Button's press (since the nightly with #6531): two writes, one effect run. A
// handler on any of them needs no `batch` (docs/coding-standards.md, Reactive views). This pins all three so an NSH
// update that loses the batch shows here.
//   nsh test src/ui/controls/dev/handler-batch.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./HandlerBatchEntry.tsx";

test("a View's press, a TextField's change and a Pressable's press each run the effect once for two writes", async () => {
  using app = await open(ENTRY, { platform: "macos", width: 400, height: 400 });
  await app.waitFor("id:pressable");
  const runs = () => Number(app.texts().find((text) => text.startsWith("runs:"))!.slice("runs:".length));
  const runsAfter = async (act: () => Promise<unknown>) => {
    const before = runs();
    await act();
    await app.waitUntil(() => runs() > before);
    return runs() - before;
  };
  expect(await runsAfter(() => app.press("id:view"))).toBe(1);
  expect(await runsAfter(() => app.type("id:field", "x"))).toBe(1);
  expect(await runsAfter(() => app.press("id:pressable"))).toBe(1);
});
