// Frame-by-frame flicker detector for the headless sweeps (P5: docs/qa.md "UI and performance").
// A test opens its screen with a manual clock (`open(entry, { clock: {} })`), marks the frame before an update, names the
// phase the update starts (`recorder.phase`), then moves the clock one display frame at a time (`step`), which records what
// is on screen after each frame. `findFlickers` returns the frames where a list or a stable view went wrong.
// Test code only: nothing here ships.
//
// Two kinds of phase (the test says which):
//  - steady: a host event or an animation. Nothing stable may change in it: a count, an anchor, a text. Any change is a flicker.
//  - gesture: a user action (typing, a press). A change may stay (the filter applied), but nothing may bounce back within the
//    phase: a count that dips and rises again, an anchor that returns to an earlier place, a text gone for a frame and back.
import type { App, LayoutTreeNode, ViewLayout, WorkCounts } from "nsh/test";

/** What a sweep records after every frame. Names make a finding read by what it is about. */
export interface SweepProbe {
  /** Row counts of lists. */
  counts?: Record<string, () => number>;
  /** Selectors of stable views (the first row, the composer, the header). */
  anchors?: Record<string, string>;
  /** Anchor names whose screen y must not change in any frame, gestures included (a disclosure trigger). */
  heldY?: string[];
  /** Texts that must stay on screen (a text gone for a frame and back is a flicker). */
  texts?: string[];
}

export interface Frame {
  /** 0 is the first frame recorded; each step adds one. */
  index: number;
  counts: Record<string, number>;
  layouts: Record<string, ViewLayout | null>;
  texts: string[];
  work: WorkCounts;
}

export interface Phase {
  label: string;
  /** The index of the first frame recorded after the update; the frame before it is the baseline. */
  start: number;
  steady: boolean;
}

export type FlickerKind = "count-changed" | "count-dip" | "anchor-moved" | "anchor-toggled" | "anchor-bounced" | "anchor-overshot" | "text-gap" | "mount-burst";

export interface Flicker {
  frame: number;
  kind: FlickerKind;
  name: string;
  phase: string;
  detail: string;
}

export interface DetectOptions {
  /** Mount items one frame may send the platform in a steady phase. More is a list reset: an update that remounts its rows. */
  mountBudget?: number;
}

export interface Recorder {
  readonly frames: Frame[];
  readonly phases: Phase[];
  /** Records the current frame without moving the clock (the baseline before an update). */
  mark(): Frame;
  /** Starts a phase at the next frame (see above). */
  phase(label: string, steady: boolean): void;
  /** Moves the clock one display frame (16 ms by default) and records it. */
  step(ms?: number): Promise<Frame>;
  /** `step` n times. */
  run(n: number, ms?: number): Promise<void>;
}

const MOVE_TOLERANCE = 0.5;

function sample(app: App, probe: SweepProbe, index: number): Frame {
  const counts: Record<string, number> = {};
  for (const [name, read] of Object.entries(probe.counts ?? {})) counts[name] = read();
  return { index, counts, layouts: anchorLayouts(app, probe.anchors ?? {}), texts: app.texts(), work: app.workCounts() };
}

/** Every view's place by testID; null once two share one, so `layout()` picks between them as for any other selector. */
function viewsByTestID(app: App): Map<string, ViewLayout | null> {
  const byId = new Map<string, ViewLayout | null>();
  const walk = ({ testID, frame, hidden, clipped, children }: LayoutTreeNode) => {
    if (testID) byId.set(testID, byId.has(testID) || hidden || clipped ? null : { ...frame, hidden, clipped });
    children.forEach(walk);
  };
  app.layoutTree().forEach(walk);
  return byId;
}

/** Where each anchor is, by name. Each `layout()` call places the whole tree again and a sweep reads after every frame, so
 * two or more plain `id:` anchors share one `layoutTree()`. For fewer the tree costs more than it saves: enough, in the
 * disclosure sweeps, to overrun NSH's 2 s budget for a call into JS on a loaded host. */
function anchorLayouts(app: App, anchors: Record<string, string>): Record<string, ViewLayout | null> {
  const read = Object.entries(anchors).map(([name, selector]) => ({ name, selector, testID: /^id:([\w-]+)$/.exec(selector)?.[1] }));
  const byId = read.filter((anchor) => anchor.testID).length > 1 ? viewsByTestID(app) : undefined;
  const layouts: Record<string, ViewLayout | null> = {};
  for (const { name, selector, testID } of read) layouts[name] = (testID ? byId?.get(testID) : undefined) ?? app.layout(selector);
  return layouts;
}

/** Records the app's frames for one scenario. The app must be open on a manual clock. */
export function recorder(app: App, probe: SweepProbe): Recorder {
  const frames: Frame[] = [];
  const phases: Phase[] = [];
  const mark = (): Frame => {
    const frame = sample(app, probe, frames.length);
    frames.push(frame);
    return frame;
  };
  return {
    frames,
    phases,
    mark,
    phase(label, steady) {
      phases.push({ label, start: frames.length, steady });
    },
    async step(ms = 16) {
      await app.clock!.runFor(ms);
      return mark();
    },
    async run(n, ms = 16) {
      for (let i = 0; i < n; i++) {
        await app.clock!.runFor(ms);
        mark();
      }
    },
  };
}

function same(a: ViewLayout | null, b: ViewLayout | null): boolean {
  if (!a || !b) return a === b;
  return (
    Math.abs(a.x - b.x) <= MOVE_TOLERANCE &&
    Math.abs(a.y - b.y) <= MOVE_TOLERANCE &&
    Math.abs(a.width - b.width) <= MOVE_TOLERANCE &&
    Math.abs(a.height - b.height) <= MOVE_TOLERANCE &&
    a.hidden === b.hidden &&
    a.clipped === b.clipped
  );
}

function geometryMoved(a: ViewLayout, b: ViewLayout): boolean {
  return (["x", "y", "width", "height"] as const).some((k) => Math.abs(a[k] - b[k]) > MOVE_TOLERANCE);
}

function describe(a: ViewLayout | null, b: ViewLayout | null): string {
  if (!a || !b) return (a ? "shown" : "absent") + " -> " + (b ? "shown" : "absent");
  const moved = (["x", "y", "width", "height"] as const).filter((k) => Math.abs(a[k] - b[k]) > MOVE_TOLERANCE).map((k) => k + " " + a[k] + "->" + b[k]);
  if (a.hidden !== b.hidden || a.clipped !== b.clipped) moved.push("hidden " + a.hidden + "->" + b.hidden + ", clipped " + a.clipped + "->" + b.clipped);
  return moved.join(", ");
}

/** The flickers in `frames`, in frame order. Without phases the whole recording is one steady phase. */
export function findFlickers(frames: Frame[], probe: SweepProbe, phases: Phase[] = [], options: DetectOptions = {}): Flicker[] {
  const found: Flicker[] = [];
  const list = phases.length > 0 ? phases : [{ label: "all", start: 1, steady: true }];
  list.forEach((ph, p) => {
    const end = p + 1 < list.length ? list[p + 1]!.start : frames.length;
    const from = Math.max(1, ph.start);
    const lo = Math.max(0, ph.start - 1);
    const note = (frame: number, kind: FlickerKind, name: string, detail: string) => found.push({ frame, kind, name, phase: ph.label, detail });

    for (const name of Object.keys(probe.counts ?? {})) {
      const series = frames.map((f) => f.counts[name]!);
      for (let i = from; i < end; i++) {
        if (ph.steady && series[i] !== series[i - 1]) note(i, "count-changed", name, series[i - 1] + " -> " + series[i]);
        if (series[i]! < series[i - 1]! && series.slice(i + 1, end).some((v) => v > series[i]!))
          note(i, "count-dip", name, series[i - 1] + " -> " + series[i] + ", then back up");
      }
    }

    for (const name of Object.keys(probe.anchors ?? {})) {
      const seen = frames.map((f) => f.layouts[name] ?? null);
      for (let i = from; i < end; i++) {
        const a = seen[i - 1]!;
        const b = seen[i]!;
        if (ph.steady && !same(a, b)) note(i, a && b && geometryMoved(a, b) ? "anchor-moved" : "anchor-toggled", name, describe(a, b));
        if (!same(a, b) && lo <= i - 2 && seen.slice(lo, i - 1).some((v) => same(v, b)))
          note(i, "anchor-bounced", name, describe(a, b) + " (back to an earlier place)");
        // A view that goes one way and then the other within two frames: a row placed in a stale spot for a frame.
        const before = seen[i - 2];
        if (lo <= i - 2 && before && a && b) {
          const first = a.y - before.y;
          const second = b.y - a.y;
          if (Math.abs(first) > MOVE_TOLERANCE && Math.abs(second) > MOVE_TOLERANCE && Math.sign(first) !== Math.sign(second))
            note(i, "anchor-overshot", name, "y " + before.y + " -> " + a.y + " -> " + b.y);
        }
      }
    }

    for (const name of probe.heldY ?? []) {
      const seen = frames.map((f) => f.layouts[name] ?? null);
      for (let i = from; i < end; i++) {
        const a = seen[i - 1]!;
        const b = seen[i]!;
        if (!a || !b) note(i, "anchor-toggled", name, describe(a, b));
        else if (Math.abs(a.y - b.y) > MOVE_TOLERANCE) note(i, "anchor-moved", name, describe(a, b));
      }
    }

    for (const text of probe.texts ?? []) {
      const shown = frames.map((f) => f.texts.includes(text));
      for (let i = from; i < end; i++) if (shown[i - 1] && !shown[i] && shown.slice(i + 1, end).includes(true)) note(i, "text-gap", text, "gone for a frame, then back");
    }

    if (ph.steady && options.mountBudget !== undefined) {
      for (let i = from; i < end; i++) {
        const mounted = frames[i]!.work.mountItems - frames[i - 1]!.work.mountItems;
        if (mounted > options.mountBudget) note(i, "mount-burst", "mountItems", mounted + " mount items in one frame");
      }
    }
  });
  return found.sort((x, y) => x.frame - y.frame);
}
