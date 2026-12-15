// The Needs you dialog for the TUI sidebar: a centred box showing one `needs_user` item, 64 columns
// wide (1-column border + 3 columns padding each side leaves 56 of content). d (a modal-mode keymap
// layer created in the show render) and the clickable "dismiss" footer word send needs.resolve
// through the plugin RPC and close; the clickable "close" word and esc (the host's modal stack)
// close. None of this was verified in a live TUI.
import type { Plugin } from "@opencode/plugin/tui";
import type { WorkNeed } from "../work/shared";
import { displayWidth } from "./work-rows";

export const DIALOG_WIDTH = 64;
export const DIALOG_CONTENT_WIDTH = DIALOG_WIDTH - 2 - 6;

/** "just now", "12 minutes ago", "1 hour ago", "3 days ago", "2 months ago". */
export function relativeAge(created: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - created) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? "" : "s"} ago`;
}

/** Cuts a word wider than `width` into pieces ending in "…", keeping the remainder last. */
function cutWord(word: string, width: number): string[] {
  const pieces: string[] = [];
  let rest = word;
  while (displayWidth(rest) > width) {
    let cut = "";
    let used = 0;
    for (const char of rest) {
      const w = displayWidth(char);
      if (used + w > width - 1) break;
      cut += char;
      used += w;
    }
    if (!cut) break;
    pieces.push(cut + "…");
    rest = rest.slice(cut.length);
  }
  return [...pieces, rest];
}

/** Wraps text at `width` columns on whitespace; a word wider than the width is cut with "…". */
export function wrapText(text: string, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const words: string[] = [];
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      const parts = cutWord(word, width);
      word = parts.at(-1) ?? "";
      words.push(...parts.slice(0, -1));
      if (word) words.push(word);
    }
    let line = "";
    for (const word of words) {
      if (!line) line = word;
      else if (displayWidth(line) + 1 + displayWidth(word) <= width) line += ` ${word}`;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

export type DialogSpanTone = "bold" | "muted" | "base" | "warning" | "primary";
export interface DialogSpan {
  text: string;
  tone: DialogSpanTone;
}
/** One drawn line of the dialog: its spans and whether a blank line follows it. */
export interface DialogLine {
  kind: "header" | "title" | "detail" | "from" | "footer";
  spans: DialogSpan[];
  gapAfter?: boolean;
}

export interface NeedDialogInput {
  need: Pick<WorkNeed, "id" | "title" | "detail" | "agent" | "created">;
  sessionTitle?: string;
  now: number;
}

/** The dialog's lines in order: header, title, detail, source, footer. */
export function needDialogLines(input: NeedDialogInput): DialogLine[] {
  const { need } = input;
  const lines: DialogLine[] = [
    { kind: "header", spans: [{ text: "Needs you", tone: "bold" }] },
    { kind: "title", spans: [{ text: need.title, tone: "bold" }], gapAfter: true },
  ];
  if (need.detail)
    for (const text of wrapText(need.detail, DIALOG_CONTENT_WIDTH))
      lines.push({ kind: "detail", spans: [{ text, tone: "base" }] });
  const parts = [
    ...(need.agent ? [need.agent] : []),
    relativeAge(need.created, input.now),
    ...(input.sessionTitle ? [input.sessionTitle] : []),
  ];
  lines.push(
    { kind: "from", spans: [{ text: `From ${parts.join(" · ")}`, tone: "muted" }], gapAfter: true },
    {
      kind: "footer",
      spans: [
        { text: "dismiss", tone: "warning" },
        { text: " d", tone: "muted" },
        { text: "  ", tone: "base" },
        { text: "close", tone: "primary" },
        { text: " esc", tone: "muted" },
      ],
    },
  );
  return lines;
}

/** The OpenTUI node functions the dialog builds with (the sidebar's Dom). */
export interface DialogDom {
  createElement(tag: string): object;
  createTextNode(value: string): object;
  insertNode(parent: object, node: object): void;
  setProp(node: object, name: string, value: unknown): unknown;
}

type ToneColor = unknown;
/** The theme tokens the dialog uses; resolved by the caller from context.theme. */
export interface DialogColors {
  base: ToneColor;
  muted: ToneColor;
  warning: ToneColor;
  border: ToneColor;
  background: ToneColor;
}

/** The text colour for a span tone. */
export function dialogColors(context: Pick<Plugin.Context, "theme">): DialogColors {
  const { theme } = context;
  return {
    base: theme.text.base,
    muted: theme.text.muted,
    warning: theme.text.feedback.warning.base,
    border: theme.border.base,
    background: theme.surface("dialog").background.base,
  };
}

/** What the dialog's footer does on a click. */
export interface NeedDialogActions {
  dismiss?: () => void;
  close?: () => void;
}

/** Builds the dialog's box for `input`; the rendered text lives in text nodes under boxes. */
export function needDialogNode(
  dom: DialogDom,
  colors: DialogColors,
  input: NeedDialogInput,
  actions: NeedDialogActions = {},
): object {
  const row = (children: (object | string)[]) => {
    const node = dom.createElement("box");
    dom.setProp(node, "flexDirection", "row");
    for (const child of children)
      dom.insertNode(node, typeof child === "string" ? dom.createTextNode(child) : child);
    return node;
  };
  const bar = (
    spans: { text: string; tone: "bold" | "muted" | "base" | "warning" | "primary" }[],
    right?: string,
  ) => {
    const parts: object[] = [];
    for (const s of spans) {
      let color = colors.base;
      if (s.tone === "muted") color = colors.muted;
      else if (s.tone === "warning") color = colors.warning;
      const node = dom.createElement("text");
      dom.setProp(node, "fg", color);
      if (s.tone === "bold") {
        const b = dom.createElement("b");
        dom.insertNode(b, dom.createTextNode(s.text));
        dom.insertNode(node, b);
      } else dom.insertNode(node, dom.createTextNode(s.text));
      // The footer's "dismiss" and "close" words are clickable links to the same actions as d and esc.
      if (s.text === "dismiss" || s.text === "close") {
        const run = s.text === "dismiss" ? actions.dismiss : actions.close;
        if (run) {
          const target = s.text === "dismiss" ? "dismiss" : "close";
          dom.setProp(node, "onMouseUp", () =>
            target === "dismiss" ? actions.dismiss?.() : actions.close?.(),
          );
        }
      }
      parts.push(node);
    }
    if (right !== undefined) {
      const gap = Math.max(
        1,
        DIALOG_WIDTH - 8 - spans.reduce((n, s) => n + s.text.length, 0) - right.length,
      );
      parts.push(dom.createTextNode(" ".repeat(gap)));
      const esc = dom.createElement("text");
      dom.setProp(esc, "fg", colors.muted);
      dom.insertNode(esc, dom.createTextNode(right));
      parts.push(esc);
    }
    return row(parts);
  };
  const box = dom.createElement("box");
  dom.setProp(box, "width", DIALOG_WIDTH);
  dom.setProp(box, "alignSelf", "center");
  dom.setProp(box, "flexDirection", "column");
  dom.setProp(box, "border", true);
  dom.setProp(box, "borderStyle", "single");
  dom.setProp(box, "borderColor", colors.border);
  dom.setProp(box, "backgroundColor", colors.background);
  dom.setProp(box, "paddingTop", 1);
  dom.setProp(box, "paddingBottom", 1);
  dom.setProp(box, "paddingLeft", 3);
  dom.setProp(box, "paddingRight", 3);
  const blank = () => dom.createElement("box");
  for (const line of needDialogLines(input)) {
    if (line.kind === "header") dom.insertNode(box, bar(line.spans, "esc"));
    else dom.insertNode(box, bar(line.spans));
    if (line.gapAfter) dom.insertNode(box, blank());
  }
  return box;
}

/** The RPC client's method that dismisses a need. */
export interface DismissClient {
  "annotations.apply"(input: {
    sessionID: string;
    ops: { op: "needs.resolve"; id: string }[];
  }): Promise<unknown>;
}

export interface OpenNeedDialogInput {
  sessionID: string;
  need: Pick<WorkNeed, "id" | "title" | "detail" | "agent" | "created">;
  sessionTitle?: string;
  context: DialogContext;
  dom: DialogDom;
  rpc: DismissClient;
  now?: () => number;
  onDismissed?: () => void;
}

/** The part of the TUI context the dialog needs. */
export type DialogContext = Pick<Plugin.Context, "ui" | "theme" | "keymap">;

/**
 * Shows the Needs you dialog for one item. d dismisses it through annotations.apply and closes
 * the dialog, and the footer's "dismiss" and "close" words do the same and close on click. The
 * key binding is a keymap layer created inside the dialog's show render, so it is removed when
 * the host closes the dialog (esc, ctrl+c, backdrop or clear) and our onClose runs. Returns a
 * function that closes the dialog early. None of this was verified in a live TUI.
 */
export function openNeedDialog(input: OpenNeedDialogInput): () => void {
  const { context, need, sessionID } = input;
  let closed = false;
  let settling = false;
  const close = () => {
    if (closed) return;
    closed = true;
    context.ui.dialog.clear();
  };
  const dismiss = () => {
    if (closed || settling) return;
    settling = true;
    Promise.resolve()
      .then(() =>
        input.rpc["annotations.apply"]({
          sessionID,
          ops: [{ op: "needs.resolve", id: need.id }],
        }),
      )
      .catch(() => {})
      .finally(() => {
        close();
        input.onDismissed?.();
      });
  };
  const onClose = () => {
    closed = true;
  };
  context.ui.dialog.show(() => {
    // The dialog host pushes the "modal" input mode while a dialog is open, so the command is
    // bound in that mode (a layer's default "base" mode is not active under a dialog).
    context.keymap.layer(() => ({
      mode: "modal",
      commands: [{ bind: "d", run: dismiss }],
    }));
    const node = needDialogNode(
      input.dom,
      dialogColors(context),
      { need, sessionTitle: input.sessionTitle, now: input.now?.() ?? Date.now() },
      { dismiss, close },
    );
    return node as never;
  }, onClose);
  context.ui.dialog.set({ size: "large", centered: true });
  return close;
}
