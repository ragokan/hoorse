// Paced reveal for streaming assistant and reasoning text.
//
// - A cut never splits a character (`Intl.Segmenter`, which core/intl.ts installs: NSH's engine has none).
// - No JS-side fence withholding: NSH's TextView streaming repair already holds back a fence's
//   opening line and the start of its closer, so a partial closing fence never flashes as code.
import { cleanup, effect, signal, untracked } from "nsh";
import "../../core/intl";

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
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** What may continue the character before it: marks, emoji and their joiners, flags, Hangul jamo, a line feed after a return. */
const MAY_CONTINUE = /^[\n\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\u{e0020}-\u{e007f}\u1100-\u11ff]/u;

function startsCharacter(text: string, at: number): boolean {
  const unit = text.charCodeAt(at);
  if (unit < 0xa9) return unit !== 0x0a;
  return (unit < 0xdc00 || unit > 0xdfff) && !MAY_CONTINUE.test(text.slice(at, at + 2));
}

/**
 * The last cut at or before `index` that splits no character a reader sees as one (an emoji sequence, a flag, a letter
 * with its marks). Runs each frame: a plain letter there is answered at once, and only the text from the last one is
 * segmented otherwise.
 */
export function clampToSafeRevealBoundary(text: string, index: number): number {
  if (index <= 0) return 0;
  if (index >= text.length) return text.length;
  let from = index;
  while (from > 0 && !startsCharacter(text, from)) from--;
  if (from === index) return index;
  // Two code points past the cut: a joiner continues an emoji only when another follows it.
  return from + GRAPHEMES.segment(text.slice(from, index + 4)).containing(index - from)!.index;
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
