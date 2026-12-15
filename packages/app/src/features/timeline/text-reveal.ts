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

export function computeRevealStep(input: { backlog: number; elapsedMs: number; horizonMs?: number }): number {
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

type Segmenter = { segment(text: string): { containing(index: number): { index: number } | undefined } };
const graphemeSegmenter: Segmenter | null = (() => {
  const intl = (globalThis as { Intl?: { Segmenter?: new (locale?: string, options?: object) => Segmenter } }).Intl;
  return typeof intl?.Segmenter === "function" ? new intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
})();

/** Code points that attach to the one before them: joiners, variation selectors, combining marks, skin tones, tags. */
function attachesToPrevious(codePoint: number): boolean {
  return (
    codePoint === ZERO_WIDTH_JOINER ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff) ||
    (codePoint >= 0xe0020 && codePoint <= 0xe007f) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff)
  );
}

export function clampToSafeRevealBoundary(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  if (graphemeSegmenter) return graphemeSegmenter.segment(text).containing(index)?.index ?? 0;
  let cut = index;
  // Never split a surrogate pair.
  const unit = text.charCodeAt(cut);
  if (unit >= 0xdc00 && unit <= 0xdfff) cut -= 1;
  // Step back over marks that attach to the previous character, and the joiner before a ZWJ partner.
  while (cut > 0) {
    const codePoint = text.codePointAt(cut) ?? 0;
    const previous = text.charCodeAt(cut - 1);
    if (attachesToPrevious(codePoint) || previous === ZERO_WIDTH_JOINER) {
      cut -= 1;
      const low = text.charCodeAt(cut);
      if (low >= 0xdc00 && low <= 0xdfff && cut > 0) cut -= 1;
      continue;
    }
    break;
  }
  return cut;
}

export function nextTextRevealFrame(previousFrameAtMs: number | null, timestampMs: number) {
  const elapsedMs = previousFrameAtMs === null ? TEXT_REVEAL_FRAME_INTERVAL_MS : timestampMs - previousFrameAtMs;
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

export function advanceTextReveal(state: TextRevealState, elapsedMs: number, horizonMs?: number): TextRevealState {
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

export function visibleRevealedText(state: TextRevealState, options?: { streaming?: boolean }): string {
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