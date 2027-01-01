// The prompt index's search and snippets, the rail's dock-style magnification, the active prompt and the
// rail's hover intent.
import { signal, untracked } from "nsh";
import { CHAT_COLUMN_SIDE_PADDING } from "../../../app/constants";
import { compareText } from "../../../core";

export interface ChatPrompt {
  messageID: string;
  /** ISO time of the prompt. */
  timestamp: string;
  /** One line, at most 120 characters. */
  preview: string;
  /** What the jump picker searches (the prompt, attachment and comment names). */
  text?: string;
}

export interface ChatPromptIndex {
  epoch: string;
  prompts: ChatPrompt[];
}

export const CHAT_OUTLINE_RAIL_WIDTH = 36;
/** `SPACING[2]`. */
export const CHAT_OUTLINE_RAIL_LEFT = 8;
/** The pane must be this wide for the rail (`@container (min-width: 918px)`). */
export const CHAT_OUTLINE_MIN_PANEL_WIDTH = 918;
/**
 * The column's side padding while the rail shows: the left clears the rail; the right
 * is `clamp(16, width - left - contentMaxWidth, left)`, so a centered column keeps its center.
 * `contentMaxWidth` is `null` for Full window: no cap, so the right keeps the base padding.
 */
export function chatColumnRailGutters(paneWidth: number, contentMaxWidth: number | null): { left: number; right: number } {
  const left = CHAT_COLUMN_SIDE_PADDING + CHAT_OUTLINE_RAIL_LEFT + CHAT_OUTLINE_RAIL_WIDTH;
  const right =
    contentMaxWidth === null
      ? CHAT_COLUMN_SIDE_PADDING
      : Math.min(left, Math.max(CHAT_COLUMN_SIDE_PADDING, paneWidth - left - contentMaxWidth));
  return { left, right };
}

const searchIndexes = new WeakMap<ChatPromptIndex, { prompt: ChatPrompt; text: string }[]>();

/** The prompts containing `query` (case-insensitive), newest first. */
export function matchingPrompts(index: ChatPromptIndex | undefined | null, query: string): ChatPrompt[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!index) return [];
  let rows = searchIndexes.get(index);
  if (!rows) {
    rows = [...index.prompts]
      .sort((a, b) => compareText(b.timestamp, a.timestamp))
      .map((prompt) => ({ prompt, text: (prompt.text ?? prompt.preview).toLocaleLowerCase() }));
    searchIndexes.set(index, rows);
  }
  return rows.filter((row) => row.text.includes(needle)).map((row) => row.prompt);
}

/** A row's text: about 140 characters around the first match. */
export function promptSnippet(prompt: ChatPrompt, query: string): string {
  const text = (prompt.text ?? prompt.preview).replace(/\s+/g, " ").trim();
  const match = text.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase());
  const start = Math.max(0, match - 30);
  const end = Math.min(text.length, Math.max(start + 140, match + query.trim().length));
  return `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/** Slots further than this from the pointer keep their resting size. */
export const OUTLINE_MAGNIFY_RADIUS = 3;

/** Dock-style falloff: 1 under the pointer, easing to 0 at the radius (a raised cosine). */
export function promptTickMagnification(slotDistance: number): number {
  const distance = Math.abs(slotDistance);
  if (!Number.isFinite(distance) || distance >= OUTLINE_MAGNIFY_RADIUS) return 0;
  return (1 + Math.cos((Math.PI * distance) / OUTLINE_MAGNIFY_RADIUS)) / 2;
}

/**
 * A long chat's ticks as they are drawn, each on whole pixels (`pixel`: one's size in points), from the top of a strip
 * laid out at `top`: a tick's middle, and the tick a point is on. That is the one drawn nearest, the last of several
 * in one place, so the pointer picks the tick it sees and reaches the last prompt however thin the ticks are.
 */
export function stripTicks(strip: { count: number; slot: number; top: number; pixel: number }) {
  const { count, slot, top, pixel } = strip;
  const snap = (y: number) => Math.round(y / pixel) * pixel;
  // A pill at rest is 2 pt high; its top is what goes on a whole pixel.
  const middle = (index: number) => snap(top + (index + 0.5) * slot - 1) + 1 - snap(top);
  const indexAt = (y: number) => {
    // Rounding moves a middle by a pixel at most: this tick is above the point, and the distance falls from it on.
    let index = Math.min(count - 1, Math.max(0, Math.floor((y - pixel) / slot) - 1));
    while (index < count - 1 && Math.abs(middle(index + 1) - y) <= Math.abs(middle(index) - y)) index++;
    return index;
  };
  return { middle, indexAt };
}

/** The last prompt before the loaded transcript: the one a loaded turn with no prompt of its own belongs to. */
export function newestUnloadedPromptID(prompts: readonly ChatPrompt[], transcriptIDs: readonly string[]): string | null {
  const loaded = new Set(transcriptIDs);
  let unloaded: string | null = null;
  for (const prompt of prompts) {
    if (loaded.has(prompt.messageID)) break;
    unloaded = prompt.messageID;
  }
  return unloaded;
}

/**
 * The prompt whose turn the reader is inside: the last indexed prompt at or before the anchor message
 * (the one at the rail's reading line), in transcript order. IDs do not sort in transcript order
 * (automation prompts are `msg_aut_*`, which sort after every `msg_2…` id, and a queued prompt keeps its
 * admission id), so the walk runs over `transcriptIDs`, the loaded messages oldest first. A turn whose
 * prompt is not loaded yet belongs to the newest prompt before the first loaded one: loaded history is
 * the transcript's tail, so the unloaded prompts sit before it. An anchor outside `transcriptIDs` falls back to id order.
 */
export function resolveActivePromptID(
  prompts: readonly ChatPrompt[],
  anchorMessageID: string | null,
  transcriptIDs: readonly string[] = [],
  /** The ids of `prompts` and the newest one not loaded: a caller that asks as the reader scrolls keeps both. */
  promptIDs: ReadonlySet<string> = new Set(prompts.map((prompt) => prompt.messageID)),
  unloaded: () => string | null = () => newestUnloadedPromptID(prompts, transcriptIDs),
): string | null {
  if (anchorMessageID === null) return null;
  const position = transcriptIDs.indexOf(anchorMessageID);
  if (position >= 0) {
    for (let at = position; at >= 0; at--) if (promptIDs.has(transcriptIDs[at]!)) return transcriptIDs[at]!;
    return unloaded();
  }
  let active: string | null = null;
  for (const prompt of prompts) {
    if (prompt.messageID > anchorMessageID) break;
    active = prompt.messageID;
  }
  return active;
}

// ---- the strip's place ----

/** How long the preview of a screen reader's step stays. */
const UNSEEN_PREVIEW_MS = 4_000;

/**
 * Where the keys or a screen reader are on the strip, the prompt being read until they move. `preview` shows a
 * prompt's text, or none; a press takes only that down, and the keys go on from the prompt they pressed.
 */
export function createStripPlace(input: {
  last: () => number;
  reading: () => number;
  preview: (index: number | null) => void;
  schedule: (callback: () => void, delayMs: number) => number;
  cancel: (timerId: number) => void;
}) {
  const hasFocus = signal(false);
  const place = signal<number | null>(null);
  let timerId: number | null = null;
  const dispose = () => {
    if (timerId !== null) input.cancel(timerId);
    timerId = null;
  };
  const step = (to: number) => {
    place.set(Math.min(input.last(), Math.max(0, to)));
    input.preview(untracked(place));
  };
  return {
    hasFocus,
    // A staged revert takes prompts from the end: the place stays on one that is left.
    current: () => Math.min(input.last(), place() ?? input.reading()),
    step,
    /** A screen reader's step: it need not focus the strip, so nothing tells when it has gone and the preview leaves by itself. */
    stepUnseen(to: number) {
      step(to);
      dispose();
      timerId = input.schedule(() => {
        timerId = null;
        if (!untracked(hasFocus)) input.preview(null);
      }, UNSEEN_PREVIEW_MS);
    },
    focusIn: () => hasFocus.set(true),
    focusOut() {
      hasFocus.set(false);
      place.set(null);
      input.preview(null);
    },
    /** After a click or a screen reader's press the place is the prompt being read again. */
    pressed(byKey: boolean) {
      if (!byKey || !untracked(hasFocus)) place.set(null);
      input.preview(null);
    },
    dispose,
  };
}

// ---- hover intent ----

export interface ChatOutlineHoverIntent {
  enter(point: { x: number; y: number }): void;
  pointAt(index: number): void;
  move(point: { x: number; y: number }): void;
  leave(): void;
  dispose(): void;
}

const INITIAL_ACTIVATION_DELAY_MS = 150;
const HORIZONTAL_TRANSIT_DISTANCE_PX = 4;

/**
 * The rail activates 150 ms after the pointer rests on a tick (or crosses the rail sideways), then
 * follows the pointer at once until it leaves.
 */
export function createChatOutlineHoverIntent(input: {
  activate: (index: number | null) => void;
  schedule: (callback: () => void, delayMs: number) => number;
  cancel: (timerId: number) => void;
}): ChatOutlineHoverIntent {
  let timerId: number | null = null;
  let candidateIndex: number | null = null;
  let motionAnchor: { x: number; y: number } | null = null;
  let active = false;
  const cancelTimer = () => {
    if (timerId === null) return;
    input.cancel(timerId);
    timerId = null;
  };
  const scheduleActivation = () => {
    if (candidateIndex === null) return;
    cancelTimer();
    timerId = input.schedule(() => {
      timerId = null;
      active = true;
      if (candidateIndex !== null) input.activate(candidateIndex);
    }, INITIAL_ACTIVATION_DELAY_MS);
  };
  return {
    enter(point) {
      motionAnchor = point;
    },
    pointAt(index) {
      candidateIndex = index;
      if (active) {
        input.activate(index);
        return;
      }
      if (timerId !== null) return;
      scheduleActivation();
    },
    move(point) {
      if (active || motionAnchor === null) return;
      const deltaX = point.x - motionAnchor.x;
      const deltaY = point.y - motionAnchor.y;
      if (Math.abs(deltaY) >= Math.abs(deltaX)) {
        motionAnchor = point;
        return;
      }
      if (Math.abs(deltaX) < HORIZONTAL_TRANSIT_DISTANCE_PX) return;
      motionAnchor = point;
      scheduleActivation();
    },
    leave() {
      cancelTimer();
      candidateIndex = null;
      motionAnchor = null;
      active = false;
      input.activate(null);
    },
    dispose() {
      cancelTimer();
      candidateIndex = null;
      motionAnchor = null;
      active = false;
    },
  };
}
