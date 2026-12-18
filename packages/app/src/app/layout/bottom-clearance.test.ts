// The bottom toast's clearance (bottom-clearance.ts): composer lanes report from effects.
//   nsh test src/app/layout/bottom-clearance.test.ts
import { effect } from "nsh";
import { expect, test } from "nsh/test";
import { composerLaneHeight, composerLaneToken, reportComposerLaneHeight } from "./bottom-clearance";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("the lanes reported in one run reach a reader once, after the run; the tallest counts", async () => {
  const seen: number[] = [];
  effect(() => void seen.push(composerLaneHeight()));
  const [first, second] = [composerLaneToken(), composerLaneToken()];
  effect(() => {
    reportComposerLaneHeight(first, 120);
    reportComposerLaneHeight(second, 90);
  });
  await tick();
  expect(seen).toEqual([0, 120]);
  // One lane going away leaves the other's.
  reportComposerLaneHeight(first, 0);
  await tick();
  expect(composerLaneHeight()).toBe(90);
  reportComposerLaneHeight(second, 0);
  await tick();
  expect(composerLaneHeight()).toBe(0);
});
