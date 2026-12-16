// Unit checks of the flicker detector (frame-sweep.ts) on synthetic frames: a steady phase may not change anything, a
// gesture phase may change once but not bounce back, and a text gone for a frame and back is a gap.
//   nsh test src/testing/frame-sweep.test.ts
import { expect, test } from "nsh/test";
import { type Frame, findFlickers, type Phase, type SweepProbe } from "./frame-sweep";

const WORK = { ops: 0, commits: 0, mountItems: 0, layouts: 0, textMeasures: 0 };
const layout = (y: number, extra: { height?: number; hidden?: boolean; clipped?: boolean } = {}) => ({
  x: 0, y, width: 300, height: extra.height ?? 40, hidden: extra.hidden ?? false, clipped: extra.clipped ?? false,
});

/** Frames from rows: count, first-anchor y, texts and mount items per frame. */
function frames(rows: Array<{ count?: number; y?: number; texts?: string[]; mount?: number }>): Frame[] {
  let mount = 0;
  return rows.map((r, index) => {
    mount += r.mount ?? 0;
    return { index, counts: { rows: r.count ?? 3 }, layouts: { first: layout(r.y ?? 10) }, texts: r.texts ?? ["Session A"], work: { ...WORK, mountItems: mount } };
  });
}

const probe: SweepProbe = { counts: { rows: () => 0 }, anchors: { first: "id:first" }, texts: ["Session A"] };
const steady: Phase[] = [{ label: "host", start: 1, steady: true }];
const gesture: Phase[] = [{ label: "press", start: 1, steady: false }];
const kinds = (found: ReturnType<typeof findFlickers>) => found.map((f) => [f.frame, f.kind]);

test("a clean steady sequence has no flicker", () => {
  expect(findFlickers(frames([{}, {}, {}]), probe, steady)).toEqual([]);
});

test("a steady phase may not change a count: a removal is count-changed", () => {
  expect(kinds(findFlickers(frames([{ count: 3 }, { count: 2 }, { count: 2 }]), probe, steady))).toEqual([[1, "count-changed"]]);
});

test("a gesture may remove a row and keep it removed", () => {
  expect(findFlickers(frames([{ count: 3 }, { count: 2 }, { count: 2 }]), probe, gesture)).toEqual([]);
});

test("a row count that dips and comes back up within a gesture is a count-dip at the dip", () => {
  expect(kinds(findFlickers(frames([{ count: 3 }, { count: 3 }, { count: 2 }, { count: 3 }]), probe, gesture))).toEqual([[2, "count-dip"]]);
});

test("a count that goes to 0 for a frame and returns is a count-dip, in a steady phase too", () => {
  const found = kinds(findFlickers(frames([{ count: 3 }, { count: 0 }, { count: 3 }]), probe, steady));
  expect(found).toContainEqual([1, "count-dip"]);
});

test("a steady stable view that moves is anchor-moved; a gesture may move it once", () => {
  const moved = frames([{ y: 10 }, { y: 10 }, { y: 14 }]);
  expect(kinds(findFlickers(moved, probe, steady))).toEqual([[2, "anchor-moved"]]);
  expect(findFlickers(moved, probe, gesture)).toEqual([]);
});

test("a gesture that moves a view and moves it back is anchor-bounced", () => {
  expect(kinds(findFlickers(frames([{ y: 10 }, { y: 14 }, { y: 14 }, { y: 10 }]), probe, gesture))).toEqual([[3, "anchor-bounced"]]);
});

test("a view that moves one way and then back the other way within two frames overshoots", () => {
  expect(kinds(findFlickers(frames([{ y: 100 }, { y: 200 }, { y: 150 }]), probe, gesture))).toEqual([[2, "anchor-overshot"]]);
  expect(findFlickers(frames([{ y: 100 }, { y: 150 }, { y: 200 }]), probe, gesture)).toEqual([]);
});

test("a move under half a point is not reported", () => {
  expect(findFlickers(frames([{ y: 10 }, { y: 10.4 }]), probe, steady)).toEqual([]);
});

test("a steady view that starts being hidden or clipped, or disappears, is anchor-toggled", () => {
  const hidden = frames([{}, {}]);
  hidden[1]!.layouts.first = layout(10, { hidden: true });
  expect(kinds(findFlickers(hidden, probe, steady))).toEqual([[1, "anchor-toggled"]]);
  const gone = frames([{}, {}]);
  gone[1]!.layouts.first = null;
  expect(kinds(findFlickers(gone, probe, steady))).toEqual([[1, "anchor-toggled"]]);
});

test("a held anchor may not move in a gesture phase, not even for one frame", () => {
  const held: SweepProbe = { anchors: { first: "id:first" }, heldY: ["first"] };
  expect(kinds(findFlickers(frames([{ y: 10 }, { y: 14 }, { y: 14 }]), held, gesture))).toEqual([[1, "anchor-moved"]]);
  expect(findFlickers(frames([{ y: 10 }, { y: 10 }, { y: 10 }]), held, gesture)).toEqual([]);
  // A width change of the held trigger is not a move.
  const resized = frames([{ y: 10 }, { y: 10 }]);
  resized[1]!.layouts.first = { ...resized[1]!.layouts.first!, width: 120 };
  expect(findFlickers(resized, held, gesture)).toEqual([]);
});

test("a text on screen that is gone for a frame and returns is a text-gap", () => {
  expect(kinds(findFlickers(frames([{}, { texts: [] }, {}]), probe, gesture))).toEqual([[1, "text-gap"]]);
  expect(findFlickers(frames([{}, { texts: [] }, { texts: [] }]), probe, gesture)).toEqual([]);
});

test("a steady frame that mounts more items than the budget is a mount-burst", () => {
  const burst = frames([{ mount: 2 }, { mount: 2 }, { mount: 300 }]);
  expect(kinds(findFlickers(burst, probe, steady, { mountBudget: 40 }))).toEqual([[2, "mount-burst"]]);
  expect(findFlickers(burst, probe, steady)).toEqual([]);
});
