// The copy feedback shared by the timeline's copy buttons (block-copy-button.tsx, turn-copy-button):
// idle → copying → copied for 1500 ms, or failed until the next press.
import { cleanup, signal } from "nsh";
import { Clipboard } from "nsh";
import { MOTION } from "../../../ui/motion";

export type CopyState = "idle" | "copying" | "copied" | "failed";

/** Writes `text` to the clipboard; rejects when the system refuses it. */
export async function copyToClipboard(text: string): Promise<void> {
  const result = await Clipboard.writeText(text);
  if (result === "failed") throw new Error("The clipboard refused the text.");
}

/**
 * The copy state of one button. `run(copy)` resolves false when there was nothing to copy (back to
 * idle) and rejects when the write failed. Call in a component body.
 */
export function createCopyFeedback() {
  const state = signal<CopyState>("idle");
  let reset: number | null = null;
  const clearReset = () => {
    if (reset !== null) clearTimeout(reset);
    reset = null;
  };
  cleanup(clearReset);
  return {
    state: () => state(),
    async run(copy: () => Promise<boolean>) {
      clearReset();
      state.set("copying");
      try {
        if (!(await copy())) {
          state.set("idle");
          return;
        }
        state.set("copied");
        reset = setTimeout(() => {
          reset = null;
          state.set("idle");
        }, MOTION.codeCopied);
      } catch {
        state.set("failed");
      }
    },
  };
}

/** The copy button's label for each state (`stateLabel` in block-copy-button.tsx). */
export function copyStateLabel(state: CopyState, idle: string): string {
  switch (state) {
    case "copying":
      return "Copying";
    case "copied":
      return "Copied";
    case "failed":
      return "Copy failed. Try again";
    default:
      return idle;
  }
}