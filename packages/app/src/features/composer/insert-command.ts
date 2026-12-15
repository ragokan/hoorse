// A `/command` or `$skill` a reply names, pressed: it goes into the session's mounted composer at the end of the
// text, after a space unless the text ends in whitespace, with a space after it;
// the caret goes to the end and the input takes the focus. With no composer mounted, nothing happens.
// The empty session's starting points (session/empty-starters.tsx) use the same registry: a bare trigger with
// the caret in it, the composer's file picker and its model picker.

export interface ComposerEditor {
  getText(): string;
  /** Replaces the text, the caret at its end. */
  replaceText(text: string): void;
  focus(): void;
  /** Opens the device file picker (the attach menu's Upload file); absent where the composer cannot attach. */
  attachFile?: () => void;
  /** Opens the model picker; absent where the composer has no model control. */
  openModelPicker?: () => void;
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

/** The text with a bare `trigger` at its end and no trailing space: the caret stays in the trigger, so its list opens. */
export function withInsertedTrigger(text: string, trigger: string): string {
  return `${text}${text && !/\s$/.test(text) ? " " : ""}${trigger}`;
}

/** A bare trigger (`/`, `@`, `$`): inserted at the end without the trailing space a finished token takes. */
export function insertComposerTrigger(hostId: string, sessionId: string, trigger: string): void {
  const editor = editors.get(editorKey(hostId, sessionId));
  if (!editor) return;
  editor.replaceText(withInsertedTrigger(editor.getText(), trigger));
  editor.focus();
}

/** The session composer's file picker, when it mounted one. */
export function attachComposerFile(hostId: string, sessionId: string): void {
  editors.get(editorKey(hostId, sessionId))?.attachFile?.();
}

/** The session composer's model picker, when it mounted one. */
export function openComposerModelPicker(hostId: string, sessionId: string): void {
  editors.get(editorKey(hostId, sessionId))?.openModelPicker?.();
}
