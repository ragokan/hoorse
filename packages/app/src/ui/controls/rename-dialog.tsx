// The app's rename form (`AdaptiveRenameModal`): one field in a `FormDialog` (a sheet in
// the compact layout, the card elsewhere), Cancel / Rename, "Saving..." while it saves, the failure above the
// actions. Sessions (the sidebar) and hosts rename through it.
import { effect, signal, untracked } from "nsh";
import { FormDialog } from "./dialog";
import { TextField } from "./fields";

export interface RenameDialogProps {
  open: boolean;
  title: string;
  /** The name it opens with; read as it opens, so a rename from elsewhere doesn't move the draft under the user. */
  initialValue: string;
  placeholder?: string;
  /** Default "Rename". */
  submitLabel?: string;
  /** Default "Saving...". */
  pendingLabel?: string;
  onClose: () => void;
  /** Saves the name; a rejection's message shows above the actions ("Unable to save" without one) and it stays. */
  onSubmit: (value: string) => Promise<void> | void;
  /** The dialog's; its parts are `<testID>-input`, `-submit`, `-cancel`, `-error`. */
  testID?: string;
}

/**
 * A rename form (`AdaptiveRenameModal`). Each opening takes the value given then (`useOpening`) and starts a fresh
 * draft with its text selected in the focused field; Rename is off until the draft differs and is valid; Return
 * submits; while it saves the field is read-only and nothing closes it; it closes once `onSubmit` resolves.
 */
export function RenameDialog(props: RenameDialogProps) {
  const start = signal(untracked(() => props.initialValue));
  const draft = signal(untracked(() => props.initialValue));
  const error = signal<string | null>(null);
  const pending = signal(false);
  effect(() => {
    if (!props.open) return;
    untracked(() => {
      const value = props.initialValue;
      start.set(value);
      draft.set(value);
      error.set(null);
      pending.set(false);
    });
  });
  const computeError = (value: string) => (value.trim() ? null : "Name is required");
  const submit = async () => {
    if (pending() || draft() === start()) return;
    const value = draft();
    const problem = computeError(value);
    if (problem) return error.set(problem);
    try {
      pending.set(true);
      await props.onSubmit(value);
      pending.set(false);
      props.onClose();
    } catch (err) {
      pending.set(false);
      error.set(err instanceof Error && err.message ? err.message : "Unable to save");
    }
  };
  const part = (name: string) => (props.testID ? `${props.testID}-${name}` : undefined);
  return (
    <FormDialog
      open={props.open}
      title={props.title}
      onClose={props.onClose}
      pending={pending()}
      error={error()}
      errorTestID={part("error")}
      cancel={{ testID: part("cancel") }}
      submit={{
        label: props.submitLabel ?? "Rename",
        pendingLabel: props.pendingLabel ?? "Saving...",
        onPress: () => void submit(),
        disabled: draft() === start() || computeError(draft()) !== null,
        testID: part("submit"),
      }}
      // One field: the sheet fits it and stands on the keyboard, rather than resting at 65 % / 90 % with an empty
      // space between the field and the actions (the sheet's default snap points; a tall gap on a phone).
      fitContent
      testID={props.testID}
    >
      <TextField
        chrome="rename"
        value={draft()}
        placeholder={props.placeholder}
        autoFocus
        selectTextOnFocus
        readonly={pending()}
        testID={part("input")}
        onChange={(value) => {
          draft.set(value);
          error.set(null);
        }}
        onSubmit={() => void submit()}
        // The field keeps Escape for itself: without this a keyboard-only rename (Cmd+Shift+R) can't be dismissed.
        onEscape={() => {
          if (!pending()) props.onClose();
        }}
      />
    </FormDialog>
  );
}