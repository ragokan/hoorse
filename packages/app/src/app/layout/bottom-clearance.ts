// What the compact shell's bottom toast has to clear above the bottom safe area: the sidebar footer in the
// open drawer, or a screen's composer lane (its keyboard lift included). The views that draw them report
// their height as they lay out; composer lanes are keyed by owner so one screen's teardown cannot clear another's.
import { signal, untracked } from "nsh";

const sidebarFooter = signal(0);
const composerLanes = signal<ReadonlyMap<number, number>>(new Map());
let nextComposerLane = 1;

export function reportSidebarFooterHeight(height: number): void {
  sidebarFooter.set(height);
}

export function sidebarFooterHeight(): number {
  return sidebarFooter();
}

/** An owner token for one mounted composer lane's reports. Call once in the component body. */
export function composerLaneToken(): number {
  return nextComposerLane++;
}

/** The lanes as the reports so far make them, until they are written after the run. */
let pendingLanes: ReadonlyMap<number, number> | undefined;

/**
 * A screen reports from an effect, so the lanes are written after that run, once for every report of it: written
 * inside it, each report would run the graph again from within the run. A timer, not a promise: the host runs a
 * promise's callback right after the effect's function returns, still inside the run.
 */
export function reportComposerLaneHeight(owner: number, height: number): void {
  const current = pendingLanes ?? untracked(composerLanes);
  if ((current.get(owner) ?? 0) === height) return;
  const next = new Map(current);
  if (height <= 0) next.delete(owner);
  else next.set(owner, height);
  if (!pendingLanes) {
    setTimeout(() => {
      const lanes = pendingLanes;
      pendingLanes = undefined;
      if (lanes) composerLanes.set(lanes);
    }, 0);
  }
  pendingLanes = next;
}

export function composerLaneHeight(): number {
  let height = 0;
  for (const lane of composerLanes().values()) height = Math.max(height, lane);
  return height;
}
