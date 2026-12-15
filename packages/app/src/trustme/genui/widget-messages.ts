// What a widget's page says to the app and what the app does with it: a link waits for the person,
// a prompt goes to the composer as the page wrote it (never sent), and the page's height is its
// content's: 150 pt until reported, at most 720. The prompt gate bounds what a page can put into the
// draft and how often; widget sizes remembers reported heights per call in one session.
import {
  WIDGET_DRAFT_MAX_LENGTH,
  WIDGET_MAX_HEIGHT,
  WIDGET_PROMPT_INTERVAL_MS,
  WIDGET_PROMPT_MAX_LENGTH,
  WIDGET_START_HEIGHT,
  parseWidgetMessage,
  widgetHeight,
  type WidgetFrameMessage,
} from "@hoorse/protocol/trustme/genui";

export { WIDGET_START_HEIGHT, WIDGET_MAX_HEIGHT, widgetHeight, parseWidgetMessage };
export type WidgetMessage = WidgetFrameMessage;

export interface WidgetHost {
  prompt(text: string): void;
  resize(height: number): void;
  openLink(url: string): void;
}

/** Hands a parsed page message to the app; only http/https links are offered. */
export function dispatchWidgetMessage(raw: unknown, host: WidgetHost): void {
  const message = parseWidgetMessage(raw);
  if (!message) return;
  if (message.type === "sendPrompt") {
    if (message.text.trim() !== "" && message.text.length <= WIDGET_PROMPT_MAX_LENGTH)
      host.prompt(message.text);
  } else if (message.type === "openLink") {
    if (/^https?:\/\//i.test(message.url)) host.openLink(message.url);
  } else {
    host.resize(message.height);
  }
}

export function isHttpLink(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/**
 * Whether a widget's prompt may go into the draft, given the draft's text: only while its card is
 * shown, in the session it was shown in, when the prompt is short and not blank, keeping the draft
 * within its bound, and one a second at most.
 */
export function createWidgetPromptGate(options: {
  session: () => string;
  live: () => boolean;
  now?: () => number;
}): (text: string, draft: string) => boolean {
  const session = options.session();
  const now = options.now ?? (() => Date.now());
  let last = -Infinity;
  return (text, draft) => {
    if (!options.live() || options.session() !== session) return false;
    if (text.trim() === "" || text.length > WIDGET_PROMPT_MAX_LENGTH) return false;
    const joined = draft.trim() === "" ? text.length : draft.length + 1 + text.length;
    if (joined > WIDGET_DRAFT_MAX_LENGTH) return false;
    const at = now();
    if (at - last < WIDGET_PROMPT_INTERVAL_MS) return false;
    last = at;
    return true;
  };
}

export const WIDGET_SIZES_LIMIT = 200;

export interface WidgetSizes {
  get(session: string, toolCallId: string): number | undefined;
  set(session: string, toolCallId: string, height: number): void;
  size(): number;
}

/** The heights widgets' pages reported, by call, for one session at a time (LRU, 200). */
export function createWidgetSizes(limit = WIDGET_SIZES_LIMIT): WidgetSizes {
  const heights = new Map<string, number>();
  let owner: string | undefined;
  const enter = (session: string) => {
    if (session === owner) return;
    heights.clear();
    owner = session;
  };
  return {
    get(session, toolCallId) {
      enter(session);
      const height = heights.get(toolCallId);
      if (height !== undefined) {
        heights.delete(toolCallId);
        heights.set(toolCallId, height);
      }
      return height;
    },
    set(session, toolCallId, height) {
      enter(session);
      heights.delete(toolCallId);
      heights.set(toolCallId, widgetHeight(height));
      for (const oldest of heights.keys()) {
        if (heights.size <= limit) break;
        heights.delete(oldest);
      }
    },
    size: () => heights.size,
  };
}

/** The dialog a widget's link waits in. */
export function widgetLinkRequest(url: string) {
  return { title: "Open this link?", message: url, confirmLabel: "Open" } as const;
}
