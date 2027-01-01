// The phone's Work sheet: the Work card with the session's tasks, over the chat. It is a sheet of its own, as the side panel's is.
import { type JSX, View } from "nsh";
import { Dialog, ToastHost, useSheetHiddenBottom } from "../../ui";
import type { SessionTasks } from "../composer";
import { WorkCard } from "./card";

export interface WorkSheetProps {
  open: boolean;
  onClose: () => void;
  hostId: string;
  sessionId: string;
  tasks: SessionTasks;
}

export function WorkSheet(props: WorkSheetProps): JSX.Element {
  return (
    <Dialog open={props.open} onClose={props.onClose} title="Work" scroll={false} flush testID="work-sheet">
      <WorkSheetBody {...props} />
    </Dialog>
  );
}

/** The card above the part of the sheet that hangs below the window at the smaller height. */
function WorkSheetBody(props: WorkSheetProps): JSX.Element {
  const hiddenBottom = useSheetHiddenBottom();
  return (
    <View class="min-h-0 flex-1" style={{ paddingBottom: hiddenBottom() }}>
      <WorkCard hostId={props.hostId} sessionId={props.sessionId} variant="sheet" tasks={props.tasks} onNavigate={props.onClose} />
      {/* The sheet covers the shell's toasts. */}
      <ToastHost />
    </View>
  );
}
