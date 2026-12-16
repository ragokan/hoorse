// Paced reveal for streaming assistant and reasoning text.
//
// - QuickJS may have no `Intl.Segmenter`; pacing is kept and cuts are clamped with a code-point fallback
//   (no surrogate, joiner, variation selector or combining mark is split).
// - No JS-side fence withholding: NSH's TextView streaming repair already holds back a fence's
//   opening line and the start of its closer, so a partial closing fence never flashes as code.
import { cleanup, effect, signal, untracked } from "nsh";

export const TEXT_REVEAL_HORIZON_MS = 150;
export const TEXT_REVEAL_FRAME_INTERVAL_MS = 1000 / 60;
const MAX_ELAPSED_MS = 250;

export function computeRevealStep(input: {
  backlog: number;
  elapsedMs: number;
  horizonMs?: number;
}): number {
  const { backlog } = input;
  if (backlog <= 0) return 0;
  const horizonMs = input.horizonMs ?? TEXT_REVEAL_HORIZON_MS;
  if (horizonMs <= 0) return backlog;
  const elapsedMs = Math.min(Math.max(input.elapsedMs, 0), MAX_ELAPSED_MS);
  if (elapsedMs <= 0) return 0;
  if (elapsedMs >= horizonMs) return backlog;
  const step = Math.ceil((backlog * elapsedMs) / horizonMs);
  return Math.min(backlog, Math.max(1, step));
}

const ZERO_WIDTH_JOINER = 0x200d;
const MARKS = /^\p{M}$/u;
const EXTEND = /^[\p{M}\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]$/u;
const EXTENDED_PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;

interface CodePoint {
  readonly start: number;
  readonly codePoint: number;
}

function codePointAtStart(text: string, start: number): CodePoint | undefined {
  if (start < 0 || start >= text.length) return undefined;
  return { start, codePoint: text.codePointAt(start)! };
}

function codePointBefore(text: string, cut: number): CodePoint | undefined {
  if (cut <= 0) return undefined;
  let start = cut - 1;
  const unit = text.charCodeAt(start);
  if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) {
    const high = text.charCodeAt(start - 1);
    if (high >= 0xd800 && high <= 0xdbff) start -= 1;
  }
  return { start, codePoint: text.codePointAt(start)! };
}

function codePointAfterStart(text: string, start: number): CodePoint | undefined {
  const item = codePointAtStart(text, start);
  if (!item) return undefined;
  return codePointAtStart(text, item.start + (item.codePoint > 0xffff ? 2 : 1));
}

/** Marks, variation selectors, emoji modifiers and tags that attach to the code point before them. */
function isExtendCodePoint(codePoint: number): boolean {
  if (codePoint < 0x0300) return false;
  return EXTEND.test(String.fromCodePoint(codePoint));
}

/** Marks that a Hangul jamo run also keeps in its trailing attachable run. */
function isMarkCodePoint(codePoint: number): boolean {
  if (codePoint < 0x0300) return false;
  return MARKS.test(String.fromCodePoint(codePoint));
}

function isControl(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
}

function isRegionalIndicator(codePoint: number): boolean {
  return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}

function isExtendedPictographic(codePoint: number): boolean {
  if (codePoint < 0xa9) return false;
  return EXTENDED_PICTOGRAPHIC.test(String.fromCodePoint(codePoint));
}

function isHangulL(codePoint: number): boolean {
  return codePoint >= 0x1100 && codePoint <= 0x115f;
}
function isHangulV(codePoint: number): boolean {
  return codePoint >= 0x1160 && codePoint <= 0x11a7;
}
function isHangulT(codePoint: number): boolean {
  return codePoint >= 0x11a8 && codePoint <= 0x11ff;
}

function countRegionalIndicatorsBefore(text: string, from: number): number {
  let count = 0;
  let cursor = from;
  while (cursor > 0) {
    const previous = codePointBefore(text, cursor)!;
    if (!isRegionalIndicator(previous.codePoint)) break;
    count += 1;
    cursor = previous.start;
  }
  return count;
}

function extendsBackToPictographic(text: string, zwjStart: number): boolean {
  let cursor = zwjStart;
  for (;;) {
    const previous = codePointBefore(text, cursor);
    if (!previous) return false;
    if (isExtendCodePoint(previous.codePoint)) {
      cursor = previous.start;
      continue;
    }
    return isExtendedPictographic(previous.codePoint);
  }
}

/** Whether the code point at `endStart` belongs to a Hangul jamo run that starts with a leading consonant. */
function endsHangulCluster(text: string, endStart: number): boolean {
  let cursor = endStart;
  for (;;) {
    const item = codePointAtStart(text, cursor);
    if (!item) return false;
    if (isHangulL(item.codePoint)) return true;
    if (isHangulV(item.codePoint)) {
      let scan = cursor;
      for (;;) {
        const before = codePointBefore(text, scan);
        if (!before) return false;
        if (isHangulL(before.codePoint)) return true;
        if (!isHangulV(before.codePoint)) return false;
        scan = before.start;
      }
    }
    if (isHangulT(item.codePoint)) {
      let scan = cursor;
      for (;;) {
        const before = codePointBefore(text, scan);
        if (!before) return false;
        if (isHangulL(before.codePoint)) return true;
        if (!isHangulT(before.codePoint) && !isHangulV(before.codePoint)) return false;
        scan = before.start;
      }
    }
    if (isMarkCodePoint(item.codePoint) || item.codePoint === ZERO_WIDTH_JOINER) {
      const before = codePointBefore(text, cursor);
      if (!before) return false;
      cursor = before.start;
      continue;
    }
    return false;
  }
}

/** Whether the cluster ending at the code point at `endStart` is an Extended_Pictographic cluster. */
function endsExtendedPictographicCluster(text: string, endStart: number): boolean {
  let cursor = endStart;
  for (;;) {
    const item = codePointAtStart(text, cursor);
    if (!item) return false;
    if (isExtendedPictographic(item.codePoint)) return true;
    if (!isExtendCodePoint(item.codePoint)) return false;
    const before = codePointBefore(text, cursor);
    if (!before || before.codePoint === ZERO_WIDTH_JOINER) return false;
    cursor = before.start;
  }
}

function hasBreakBetween(
  text: string,
  previousStart: number,
  previous: number,
  currentStart: number,
  current: number,
): boolean {
  // CR LF is one line break.
  if (previous === 0x0d && current === 0x0a) return false;
  // Controls stand alone.
  if (isControl(previous) || isControl(current)) return true;
  // Regional indicators pair from the start of their run; a complete pair ends there.
  if (isRegionalIndicator(previous)) {
    const preceding = countRegionalIndicatorsBefore(text, currentStart);
    if (isRegionalIndicator(current)) return preceding % 2 === 0;
    if (preceding % 2 === 0) return true;
  }
  if (current === ZERO_WIDTH_JOINER) {
    const following = codePointAfterStart(text, currentStart);
    if (
      following &&
      isExtendedPictographic(following.codePoint) &&
      endsExtendedPictographicCluster(text, previousStart)
    )
      return false;
    if (endsExtendedPictographicCluster(text, previousStart)) return true;
    return false;
  }
  // Marks attach to whatever precedes them; emoji modifiers and tags do too except after a Hangul run.
  if (isMarkCodePoint(current)) return false;
  if (isExtendCodePoint(current)) return endsHangulCluster(text, previousStart);
  // A joiner between two pictographs continues the chain.
  if (isExtendedPictographic(current) && previous === ZERO_WIDTH_JOINER) {
    return !extendsBackToPictographic(text, previousStart);
  }
  // Hangul jamo runs start with a leading consonant, then vowels and trailing consonants.
  if (isHangulL(previous) && (isHangulL(current) || isHangulV(current) || isHangulT(current)))
    return false;
  if (isHangulV(previous) || isHangulT(previous)) {
    if (isHangulL(current) || isHangulV(current) || isHangulT(current)) {
      let scan = previousStart;
      while (scan > 0) {
        const item = codePointBefore(text, scan)!;
        if (!isHangulL(item.codePoint) && !isHangulV(item.codePoint) && !isHangulT(item.codePoint))
          break;
        scan = item.start;
      }
      if (isHangulL(text.codePointAt(scan)!)) {
        if (isHangulV(previous) && (isHangulV(current) || isHangulT(current))) return false;
        if (isHangulT(previous) && isHangulT(current)) return false;
      }
    }
  }
  return true;
}

export function clampToSafeRevealBoundary(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  let cut = index;
  // Never split a surrogate pair.
  const unit = text.charCodeAt(cut);
  if (unit >= 0xdc00 && unit <= 0xdfff) cut -= 1;
  // Step back over the grapheme cluster that contains `cut`, one code point at a time.
  while (cut > 0) {
    const current = text.codePointAt(cut)!;
    const previous = codePointBefore(text, cut)!;
    if (hasBreakBetween(text, previous.start, previous.codePoint, cut, current)) break;
    cut = previous.start;
  }
  return cut;
}

export function nextTextRevealFrame(previousFrameAtMs: number | null, timestampMs: number) {
  const elapsedMs =
    previousFrameAtMs === null ? TEXT_REVEAL_FRAME_INTERVAL_MS : timestampMs - previousFrameAtMs;
  if (elapsedMs < TEXT_REVEAL_FRAME_INTERVAL_MS) return null;
  return { elapsedMs, frameAtMs: timestampMs - (elapsedMs % TEXT_REVEAL_FRAME_INTERVAL_MS) };
}

export interface TextRevealState {
  readonly target: string;
  readonly revealed: number;
}

export function beginTextReveal(text: string): TextRevealState {
  return { target: text, revealed: text.length };
}

export function retargetTextReveal(state: TextRevealState, text: string): TextRevealState {
  if (state.target === text) return state;
  return { target: text, revealed: Math.min(state.revealed, text.length) };
}

export function advanceTextReveal(
  state: TextRevealState,
  elapsedMs: number,
  horizonMs?: number,
): TextRevealState {
  const step = computeRevealStep({
    backlog: state.target.length - state.revealed,
    elapsedMs,
    ...(horizonMs !== undefined ? { horizonMs } : {}),
  });
  if (step <= 0) return state;
  return { target: state.target, revealed: Math.min(state.target.length, state.revealed + step) };
}

export function completeTextReveal(state: TextRevealState): TextRevealState {
  if (state.revealed >= state.target.length) return state;
  return { target: state.target, revealed: state.target.length };
}

export function isTextRevealSettled(state: TextRevealState): boolean {
  return state.revealed >= state.target.length;
}

function countTrailingRegionalIndicators(text: string): number {
  let count = 0;
  let cursor = text.length;
  while (cursor >= 2) {
    const codePoint = text.codePointAt(cursor - 2);
    if (codePoint === undefined || codePoint < 0x1f1e6 || codePoint > 0x1f1ff) break;
    count += 1;
    cursor -= 2;
  }
  return count;
}

function trimIncompleteTrailingCluster(text: string): string {
  if (text.length === 0) return text;
  const lastUnit = text.charCodeAt(text.length - 1);
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) return text.slice(0, -1);
  if (lastUnit === ZERO_WIDTH_JOINER) return text.slice(0, -1);
  if (countTrailingRegionalIndicators(text) % 2 === 1) return text.slice(0, -2);
  return text;
}

export function visibleRevealedText(
  state: TextRevealState,
  options?: { streaming?: boolean },
): string {
  if (state.revealed >= state.target.length) {
    return options?.streaming ? trimIncompleteTrailingCluster(state.target) : state.target;
  }
  return state.target.slice(0, clampToSafeRevealBoundary(state.target, state.revealed));
}

// Reveal positions by row key: List cells are recycled, so a cell showing another item must not
// carry this item's position. A row seen for the first time shows whole (`beginTextReveal`).
const revealStates = new Map<string, TextRevealState>();
const MAX_REMEMBERED = 400;

function rememberState(key: string, state: TextRevealState) {
  revealStates.delete(key);
  revealStates.set(key, state);
  if (revealStates.size > MAX_REMEMBERED) revealStates.delete(revealStates.keys().next().value!);
}

/**
 * The text to paint for a streaming row (`useRevealedText`): growth is paced at 60 Hz over a 150 ms
 * horizon, and everything shows once `phase` is "complete". Call in a component body; read the
 * result in JSX.
 */
export function createRevealedText(input: {
  key: () => string;
  text: () => string;
  phase: () => "streaming" | "complete";
}): () => string {
  const tick = signal(0);
  const read = (): TextRevealState => {
    const key = input.key();
    const text = input.text();
    const current = revealStates.get(key);
    const next = current ? retargetTextReveal(current, text) : beginTextReveal(text);
    if (next !== current) untracked(() => rememberState(key, next));
    return next;
  };

  effect(() => {
    const key = input.key();
    input.text();
    const phase = input.phase();
    const state = untracked(read);
    if (phase !== "streaming") {
      const done = completeTextReveal(state);
      if (done !== state) {
        rememberState(key, done);
        tick.update((n) => n + 1);
      }
      return;
    }
    if (isTextRevealSettled(state)) return;
    let frame: number | null = null;
    let lastFrameAt: number | null = null;
    const step = (timestamp: number) => {
      frame = null;
      const timing = nextTextRevealFrame(lastFrameAt, timestamp);
      if (!timing) {
        frame = requestAnimationFrame(step);
        return;
      }
      lastFrameAt = timing.frameAtMs;
      const currentState = revealStates.get(key) ?? state;
      const next = advanceTextReveal(currentState, timing.elapsedMs);
      if (next !== currentState) {
        rememberState(key, next);
        tick.update((n) => n + 1);
      }
      if (!isTextRevealSettled(next)) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    cleanup(() => {
      if (frame !== null) cancelAnimationFrame(frame);
    });
  });

  return () => {
    tick();
    const state = read();
    return visibleRevealedText(state, { streaming: input.phase() === "streaming" });
  };
}
