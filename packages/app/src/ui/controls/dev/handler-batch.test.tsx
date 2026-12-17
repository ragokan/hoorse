// NSH 0.10 runs the effects of a view's or an input's event handler once, after it, but not those of an nsh/base
// component's event (a Button's press): that one runs them after each write. So a press on a Pressable keeps its
// `batch` and a plain View's press or a TextField's change drops it (docs/coding-standards.md, Reactive views).
// When the Pressable case below reads +1 an NSH update batches component events too: drop the `batch` around Button
// handlers and change this test.
//   nsh test src/ui/controls/dev/handler-batch.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "./HandlerBatchEntry.tsx";

test("a View's press and a TextField's change run the effect once for two writes, a Pressable's press twice unless batched", async () => {
  const app = await open(ENTRY, { platform: "macos", width: 400, height: 400 });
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
  expect(await runsAfter(() => app.press("id:pressable"))).toBe(2);
  expect(await runsAfter(() => app.press("id:batched"))).toBe(1);
  app.dispose();
});
