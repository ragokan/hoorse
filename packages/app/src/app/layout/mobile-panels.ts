// The compact layout's panels: the agent list (the sidebar as a drawer over the session) and the
// session.
//
// One selection, `{ target, revision }`, says which panel the user asked for; every command bumps
// the revision, so a drag that started before a command can't commit over it. The drawer's position
// is an animated value on the UI thread (MobilePanels.tsx binds it): the pans move it natively and
// the commands animate it (220 ms, a bezier). The panel is *settled* once the motion
// toward the selected target ends there; `isMobilePanelActive` reads that.
import { batch, computed, Keyboard, signal, untracked, type PanActivation } from "nsh";
import { isNative } from "../platform/form-factor";

export type MobilePanelView = "agent" | "agent-list";

export interface MobilePanelSelection {
  target: MobilePanelView;
  revision: number;
}

/** How long a command's motion takes (provider.tsx ANIMATION_DURATION). */
export const MOBILE_PANEL_ANIMATION_MS = 220;
/** provider.tsx ANIMATION_EASING: `Easing.bezier(0.25, 0.1, 0.25, 1)`. */
export const MOBILE_PANEL_EASING: [number, number, number, number] = [0.25, 0.1, 0.25, 1];

// ── Selection (stores/panel-store) ──────────────────────────────────────────────────────────────

const selection = signal<MobilePanelSelection>({ target: "agent", revision: 0 });

/** The panel the user asked for and the generation that owns it (reactive). */
export function mobilePanel(): MobilePanelSelection {
  return selection();
}

/** `setMobilePanelTarget`: the same selection for the same target, else the target with a new revision. */
export function setMobilePanelTarget(current: MobilePanelSelection, target: MobilePanelView): MobilePanelSelection {
  return current.target === target ? current : { target, revision: current.revision + 1 };
}

/**
 * `dropOverlayAgentList`: only an overlay sidebar shows `agent-list`, so a docked or hidden one drops
 * it. The revision always moves, which invalidates a drag in flight.
 */
export function dropOverlayAgentList(current: MobilePanelSelection): MobilePanelSelection {
  return { target: current.target === "agent-list" ? "agent" : current.target, revision: current.revision + 1 };
}

function select(target: MobilePanelView): void {
  const current = untracked(selection);
  const next = setMobilePanelTarget(current, target);
  if (next !== current) selection.set(next);
}

/** Shows the session (closes the drawer). */
export function showMobileAgent(): void {
  select("agent");
}

/** Opens the drawer. */
export function showMobileAgentList(): void {
  select("agent-list");
}

export function toggleMobileAgentList(): void {
  select(untracked(selection).target === "agent-list" ? "agent" : "agent-list");
}

// The `revision` at which Back opened the session list: that list is the root of Back (`isRootAgentList`).
const rootListRevision = signal<number | null>(null);

/**
 * Whether the open list is the root of Back: Back opened it at `rootRevision`, and no later change to the selection
 * moved the revision since (a close, a route change, the user opening the list again, a layout that drops the
 * overlay). Nothing has to clear the mark.
 */
export function isRootAgentList(current: MobilePanelSelection, rootRevision: number | null): boolean {
  return current.target === "agent-list" && current.revision === rootRevision;
}

/** Whether the open session list is the root of Back (reactive). */
export function isRootAgentListOpen(): boolean {
  return isRootAgentList(selection(), rootListRevision());
}

/**
 * Back from a conversation: opens the session list as the root of Back, recording the selection it opened. A list
 * that is already open keeps the way it was opened, so a reveal over it changes nothing.
 */
export function openRootAgentList(): void {
  const current = untracked(selection);
  const next = setMobilePanelTarget(current, "agent-list");
  if (next === current) return;
  batch(() => {
    selection.set(next);
    rootListRevision.set(next.revision);
  });
}

// ── Drawer hold (chat-handoff/drawer-hold.ts) ────────────────────────────────────────────────────

/**
 * On a phone the drawer covers the whole window. A switch to a chat that shows rows at once keeps the drawer
 * until the chat has drawn them (`releaseMobileDrawerHold`), at most this long from the navigation, so the
 * drawer closes over a drawn chat. A chat with its rows in
 * memory draws them in the screen's first frame, so the hold lasts only until the screen has rendered; one
 * whose stored page is still being read waits for it, up to the cap. A chat that has to load opens at once,
 * on "Loading conversation".
 */
export const DRAWER_HOLD_CAP_MS = 100;

export interface DrawerHoldTarget {
  hostId: string;
  sessionId: string;
}

let hold: (DrawerHoldTarget & { timer: ReturnType<typeof setTimeout> }) | null = null;

/**
 * Keeps the drawer over a switch to `target` until its chat shows its rows, or the cap runs out (the
 * sidebar calls it as it opens a session that shows rows at once). A newer hold takes over.
 */
export function holdMobileDrawerUntilShown(target: DrawerHoldTarget): void {
  if (hold) clearTimeout(hold.timer);
  hold = { ...target, timer: setTimeout(() => releaseMobileDrawerHold(), DRAWER_HOLD_CAP_MS) };
}

/** A hold is pending: a route change leaves the drawer to it. */
export function isMobileDrawerHeld(): boolean {
  return hold !== null;
}

/**
 * The chat of `target` has drawn its rows (the session screen calls it), or the cap ran out (no target):
 * the held drawer closes. A chat other than the held one changes nothing.
 */
export function releaseMobileDrawerHold(target?: DrawerHoldTarget): void {
  const current = hold;
  if (!current) return;
  if (target && (target.hostId !== current.hostId || target.sessionId !== current.sessionId)) return;
  clearTimeout(current.timer);
  hold = null;
  showMobileAgent();
}

/** Closes the drawer and invalidates any drag in flight (Android back, a layout that drops the overlay). */
export function dismissMobileAgentList(): void {
  selection.set(dropOverlayAgentList(untracked(selection)));
}

/** `reconcileMobilePanel`: keeps `agent-list` only while the sidebar is an overlay. */
export function reconcileMobilePanel(presentation: "overlay" | "dock" | "hidden"): void {
  if (presentation === "overlay") return;
  if (untracked(selection).target === "agent-list") dismissMobileAgentList();
}

// ── Motion ──────────────────────────────────────────────────────────────────────────────────────

const settled = signal<MobilePanelView>("agent");
const moving = signal(false);
const gestureRevision = signal<number | null>(null);

/** The panel the drawer rests on: the selection once its motion ended there (reactive). */
export function settledMobilePanel(): MobilePanelView {
  return settled();
}

/** `useIsMobilePanelActive`: `panel` is the one the drawer rests on. */
export function isMobilePanelActive(panel: MobilePanelView): boolean {
  return settled() === panel;
}

/** The drawer is being dragged or animating (`isDrawerMoving`). */
export const mobilePanelMoving = computed(() => moving() || gestureRevision() !== null);

/** The presentation reports a motion starting, and one resting at `restedAt`. */
export function noteMobilePanelMotion(state: { moving: true } | { moving: false; restedAt: MobilePanelView }): void {
  batch(() => {
    moving.set(state.moving);
    if (!state.moving && untracked(selection).target === state.restedAt) {
      // publishActivePanel (provider.tsx): every rest republishes, but only a settled change to a
      // panel off the agent dismisses the keyboard (native only), so a focused composer does not
      // keep the IME over the drawer it settled under.
      if (untracked(settled) !== state.restedAt && isNative && state.restedAt !== "agent") Keyboard.dismiss();
      settled.set(state.restedAt);
    }
  });
}

/** `canBeginMobilePanelGesture`: no drag yet, the selection on `origin`, and the drawer at rest there. */
export function canBeginMobilePanelGesture(origin: MobilePanelView): boolean {
  return gestureRevision() === null && !moving() && selection().target === origin && settled() === origin;
}

/** A drag started (`gesture.begin`): it owns the current revision. */
export function beginMobilePanelGesture(): number {
  const revision = untracked(selection).revision;
  gestureRevision.set(revision);
  return revision;
}

/**
 * A drag ended (`gesture.finish`). When no command arrived meanwhile it commits `target` (a change
 * bumps the revision) and returns it; a drag a command overtook returns the selection's target, where
 * the drawer goes back to.
 */
export function finishMobilePanelGesture(target: MobilePanelView): { target: MobilePanelView; committed: boolean } {
  const started = untracked(gestureRevision);
  gestureRevision.set(null);
  const current = untracked(selection);
  if (started === null || started !== current.revision) return { target: current.target, committed: false };
  if (target === current.target) return { target, committed: false };
  selection.set(setMobilePanelTarget(current, target));
  return { target, committed: true };
}

/** NSH's native pan activation for the drawer: one way, 15 pt to activate, 10 pt across to fail. */
export const MOBILE_PANEL_PAN_ACTIVATION: Record<"open" | "close", PanActivation> = {
  open: { direction: "right", activeOffsetX: 15, failOffsetY: 10 },
  close: { direction: "left", activeOffsetX: 15, failOffsetY: 10 },
};

/** gestures.ts onEnd: past a third of the width, or flung faster than 500 pt/s, the drag leaves its origin. */
export function mobilePanelDragLeaves(input: {
  translationX: number;
  velocityX: number;
  direction: -1 | 1;
  width: number;
}): boolean {
  return input.translationX * input.direction > input.width / 3 || input.velocityX * input.direction > 500;
}

// ── Open gestures blocked (openGesturesBlocked) ─────────────────────────────────────────────────

const openBlocks = signal(0);

/** A focused surface keeps the open swipe from starting; closing still works (`yieldsToBlockedOpen`). */
export const mobilePanelOpenBlocked = computed(() => openBlocks() > 0);

/** Blocks the open swipe until the returned function runs. */
export function blockMobilePanelOpen(): () => void {
  openBlocks.set(untracked(openBlocks) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    openBlocks.set(untracked(openBlocks) - 1);
  };
}
// ── Horizontal scrollers (contexts/horizontal-scroll-context.tsx) ───────────────────────────────

const horizontalOffsets = signal<ReadonlyMap<string, number>>(new Map());

/**
 * A horizontal scroller's offset (`registerScrollOffset`; diff-viewer.tsx reports it when a drag ends): while
 * any scroller is scrolled right past 1 pt, the drawer's open swipe fails, so the swipe back scrolls it
 * (gestures.ts `failWhileScrolled`). Report under an id of the scroller's own; unregister it when it goes.
 */
export function registerHorizontalScrollOffset(id: string, offset: number): void {
  const current = untracked(horizontalOffsets);
  if (current.get(id) === offset) return;
  const next = new Map(current);
  next.set(id, offset);
  horizontalOffsets.set(next);
}

/** The scroller left (`unregisterScrollOffset`): its offset no longer holds the open swipe. */
export function unregisterHorizontalScrollOffset(id: string): void {
  const current = untracked(horizontalOffsets);
  if (!current.has(id)) return;
  const next = new Map(current);
  next.delete(id);
  horizontalOffsets.set(next);
}

/** Some registered horizontal scroller is scrolled right (`isAnyScrolledRight`), reactive. */
export const horizontalScrolledRight = computed(() => {
  for (const offset of horizontalOffsets().values()) if (offset > 1) return true;
  return false;
});
