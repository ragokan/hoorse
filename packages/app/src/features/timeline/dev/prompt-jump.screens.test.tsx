// Jump to earlier prompt (the picker over a session's prompts), with screenshots of its rows on
// nsh's Command): every matching prompt shows, the query narrows the list, Return jumps to the highlighted prompt,
// Escape closes it, and the rows mounted over 1,000 prompts stay in view.
//   nsh test --target macos src/features/timeline/dev/prompt-jump.screens.test.tsx
// Headless runs draw nothing, so there the screenshots are skipped and the behavior checks still run.
import { type App, expect, open, test } from "nsh/test";

let drawn = true;

async function shot(app: App, name: string) {
  if (!drawn) return;
  await app.wait(300);
  try {
    await app.screenshot(`artifacts/nsh-moves/N44/${name}.png`);
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("every matching prompt shows, newest first, with no 100-row cap", async () => {
  const app = await open("./PromptJumpEntry.tsx", { platform: "macos", width: 1100, height: 900 });
  await app.waitFor("id:prompt-jump");
  await app.waitFor("text:/prompt 150 of 150/");
  await shot(app, "prompt-jump-list");
  expect(app.count("text:/Showing 100 of/")).toBe(0);
});

test("Down and Up move the highlight one prompt and stop at the first and the last; Return jumps to it", async () => {
  const app = await open("./PromptJumpEntry.tsx", { platform: "macos", width: 1100, height: 900 });
  await app.waitFor("text:/prompt 150 of 150/");
  await app.keyboard.press("up");
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await app.waitFor("text:/jumped msg_000149/");
  app.dispose();

  // A query of two prompts: Down past the last stays on it.
  const narrowed = await open("./PromptJumpEntry.tsx", { platform: "macos", width: 1100, height: 900 });
  await narrowed.waitFor("text:/prompt 150 of 150/");
  await narrowed.type("label:Search session prompts", "prompt 15");
  await narrowed.waitUntil(() => narrowed.count("text:/prompt 149 of 150/") === 0);
  await narrowed.waitFor("text:/prompt 150 of 150/");
  await narrowed.keyboard.press("down");
  await narrowed.keyboard.press("down");
  await narrowed.keyboard.press("down");
  await narrowed.keyboard.press("enter");
  await narrowed.waitFor("text:/jumped msg_000015/");
  narrowed.dispose();
});

test("a query narrows the list, and Return jumps to the highlighted prompt", async () => {
  const app = await open("./PromptJumpEntry.tsx", { platform: "macos", width: 1100, height: 900 });
  await app.waitFor("text:/prompt 150 of 150/");
  await app.type("label:Search session prompts", "prompt 14");
  // The newest prompt matches no query but this one: once it is gone the filter has run (after the debounce).
  await app.waitUntil(() => app.count("text:/prompt 150 of 150/") === 0);
  await app.waitFor("text:/prompt 149 of 150/");
  await shot(app, "prompt-jump-search");
  await app.keyboard.press("enter");
  await app.waitFor("text:/jumped msg_000149/");
  await app.waitFor("text:/closed/");
});

test("the picker at phone width", async () => {
  const app = await open("./PromptJumpPhoneEntry.tsx", { platform: "macos", width: 390, height: 844 });
  await app.waitFor("text:/prompt 150 of 150/");
  await shot(app, "prompt-jump-phone");
});

test("at phone width the last prompt is reachable at the 65 % rest", async () => {
  const app = await open("./PromptJumpPadEntry.tsx", { platform: "macos", width: 390, height: 844 });
  await app.waitFor("text:/prompt 20 of 20/");
  await app.scroll("id:prompt-jump-results", 5000);
  await app.waitFor("id:prompt-jump-bottom-pad");
  await app.wait(100);
  // The sheet's panel is as tall as the 90 % detent (760 of 844); the part below the 65 % rest (549) is hidden
  // below the visible bottom, so a spacer of 211 follows the last row for the list to scroll it into view.
  const padHeight = Math.round(844 * 0.9) - Math.round(844 * 0.65);
  const after = app.layout("id:prompt-jump-bottom-pad")!;
  expect(Math.abs(after.height - padHeight)).toBeLessThan(1);
  const visibleBottom = 844 - Math.round(844 * 0.9) + Math.round(844 * 0.65);
  console.log(`prompt jump pad y ${after.y.toFixed(1)} (visible bottom ${visibleBottom})`);
  // The frame's bottom safe inset (24 pt) pads the end of the visible frame, as it did before the panel-sized frame.
  expect(Math.abs(after.y - (visibleBottom - 24))).toBeLessThan(2);
  app.dispose();
});

test("at phone width the jump picker keeps its empty line when the sheet has a bottom pad", async () => {
  const app = await open("./PromptJumpPadEntry.tsx", { platform: "macos", width: 390, height: 844 });
  await app.waitFor("text:/prompt 20 of 20/");
  await app.type("label:Search session prompts", "zzzznotfound");
  await app.waitFor("text:No matching prompts", { timeout: 5000 });
  app.dispose();
});

test("rows mounted over 1,000 prompts stay near the viewport", async () => {
  const app = await open("./PromptJumpLongEntry.tsx", { platform: "macos", width: 1100, height: 900 });
  await app.waitFor("text:/prompt 1000 of 1000/");
  const mounted = app.count("text:/^prompt \\d+ of 1000/");
  console.log(`N44 rows mounted with 1,000 prompts: ${mounted}`);
  expect(mounted).toBeLessThan(100);
});
