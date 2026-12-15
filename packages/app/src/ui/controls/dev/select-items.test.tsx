// A 300-option Select (SelectItemsEntry.tsx) counts the reads of its options' properties. After a warm-up choice,
// each open-and-choose cycle must not read every option again: the wrapper memoizes its items and lookup map (N49).
//   nsh test src/ui/controls/dev/select-items.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "./SelectItemsEntry.tsx";
const WINDOW = { platform: "macos" as const, width: 800, height: 600 };

const readsCount = (app: App) => Number((app.texts().find((text) => text.startsWith("reads ")) ?? "reads 0").slice("reads ".length));

async function choose(app: App, n: number) {
  const before = readsCount(app);
  await app.press("id:items-select");
  await app.waitFor(`id:items-option-option-${n}`);
  await app.press(`id:items-option-option-${n}`);
  await app.waitUntil(() => readsCount(app) > before);
}

test("a choice in a 300-option Select does not read every option again", async () => {
  const app = await open(ENTRY, WINDOW);
  await app.waitFor("id:items-select");
  await choose(app, 1);
  const marks = [readsCount(app)];
  for (const n of [2, 3, 4, 5]) {
    await choose(app, n);
    marks.push(readsCount(app));
  }
  const deltas = marks.slice(1).map((mark, index) => mark - marks[index]!);
  console.log(`SELECT_ITEMS reads per open and choice: ${deltas.join(", ")}`);
  // Before the memo: 8,747 per cycle (each open rebuilt the items and the lookup map over 300 options).
  expect(Math.max(...deltas)).toBeLessThan(500);
  app.dispose();
});
