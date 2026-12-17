// A `/command` or `$skill` a reply names, pressed: it goes into the session's mounted composer at the end of the
// text, after a space unless the text ends in whitespace, with a space after it;
// the caret goes to the end and the input takes the focus. With no composer mounted, nothing happens.

export interface ComposerEditor {
  getText(): string;
  /** Replaces the text, the caret at its end. */
  replaceText(text: string): void;
  focus(): void;
}

const editors = new Map<string, ComposerEditor>();
const editorKey = (hostId: string, sessionId: string) => `${hostId}\n${sessionId}`;

/** A mounted composer takes its session's inserts until the remover runs (the newest mount wins). */
export function attachComposerEditor(hostId: string, sessionId: string, editor: ComposerEditor): () => void {
  const key = editorKey(hostId, sessionId);
  editors.set(key, editor);
  return () => {
    if (editors.get(key) === editor) editors.delete(key);
  };
}

/** The text with `command` inserted at its end (`insertCommand`'s `nextText`). */
export function withInsertedCommand(text: string, command: string): string {
  return `${text}${text && !/\s$/.test(text) ? " " : ""}${command} `;
}

export function insertComposerCommand(hostId: string, sessionId: string, command: string): void {
  const editor = editors.get(editorKey(hostId, sessionId));
  if (!editor) return;
  editor.replaceText(withInsertedCommand(editor.getText(), command));
  editor.focus();
}
