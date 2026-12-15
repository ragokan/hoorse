// Up/Down history of sent messages from an empty composer, like a shell's.

export interface ComposerInputSnapshot {
  text: string;
  selection: { start: number; end: number };
}

export interface RecallKeyPress {
  key: "ArrowUp" | "ArrowDown" | string;
  /** Shift, Alt, Ctrl, or Meta was held. */
  hasModifier: boolean;
  input: ComposerInputSnapshot;
}

interface RecalledMessage {
  index: number;
  text: string;
}

/**
 * Walks the messages already sent to an agent from an empty composer, like a
 * shell's Up/Down history. A message stays recalled only while the composer
 * still holds its exact text; the first edit hands the arrows back to the caret.
 */
export class ComposerRecall {
  private recalled: RecalledMessage | null = null;

  /** True while the composer shows a recalled message the user has not edited. */
  isShowing(text: string): boolean {
    return this.recalled !== null && this.recalled.text === text;
  }

  /** Whether `key` would be taken by recall now (the keymap binds the arrows only then). */
  wouldHandle(key: "ArrowUp" | "ArrowDown", input: ComposerInputSnapshot): boolean {
    const { text, selection } = input;
    if (selection.start !== selection.end) return false;
    if (!this.isShowing(text)) return key === "ArrowUp" && text.length === 0;
    return key === "ArrowUp" ? isCaretOnFirstLine(text, selection.start) : isCaretOnLastLine(text, selection.start);
  }

  /**
   * Returns the text the composer should show for this key press, or null to
   * leave the key to the input. `readSentMessages` is newest first and is only
   * read for keys recall acts on.
   */
  handleKeyPress(event: RecallKeyPress, readSentMessages: () => readonly string[]): string | null {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return null;
    if (event.hasModifier) return null;
    const { text, selection } = event.input;
    if (selection.start !== selection.end) return null;

    const recalled = this.isShowing(text) ? this.recalled : null;
    if (!recalled) {
      this.recalled = null;
      if (event.key !== "ArrowUp" || text.length > 0) return null;
      return this.show(readSentMessages(), 0);
    }

    if (event.key === "ArrowUp") {
      if (!isCaretOnFirstLine(text, selection.start)) return null;
      return this.show(readSentMessages(), recalled.index + 1);
    }
    if (!isCaretOnLastLine(text, selection.start)) return null;
    if (recalled.index === 0) {
      this.recalled = null;
      return "";
    }
    return this.show(readSentMessages(), recalled.index - 1);
  }

  private show(messages: readonly string[], index: number): string | null {
    const text = messages[index];
    if (text === undefined) return null;
    this.recalled = { index, text };
    return text;
  }
}

function isCaretOnFirstLine(text: string, caret: number): boolean {
  const line = text.indexOf("\n");
  return line === -1 || line >= caret;
}

function isCaretOnLastLine(text: string, caret: number): boolean {
  const line = text.lastIndexOf("\n");
  return line === -1 || line < caret;
}
