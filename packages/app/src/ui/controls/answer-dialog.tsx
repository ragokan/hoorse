// The answer form of an Attention item (`AnswerDialog`): the rename form's one field, a sheet on a phone and a card
// elsewhere, with Send in place of Rename. The text goes to `onSubmit`; a rejection's message shows above the actions
// and the form stays open, so a failed send keeps what was typed.
import { RenameDialog } from "./rename-dialog";

export interface AnswerDialogProps {
  open: boolean;
  /** The item being answered: the dialog's heading. */
  title: string;
  onClose: () => void;
  /** Sends the answer; it closes once this resolves. */
  onSubmit: (text: string) => Promise<void> | void;
  testID?: string;
}

export function AnswerDialog(props: AnswerDialogProps) {
  return (
    <RenameDialog
      open={props.open}
      title={props.title}
      initialValue=""
      placeholder="Your answer, like Done"
      submitLabel="Send"
      pendingLabel="Sending..."
      onClose={props.onClose}
      onSubmit={props.onSubmit}
      testID={props.testID}
    />
  );
}
