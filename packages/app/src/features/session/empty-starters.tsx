// The empty session's starting points: three rows that do what the composer already does — attach a
// file (its Upload file picker), choose the model (its model picker) and open the `/` commands (the
// trigger in the input, where its list opens). The session screen shows them in place of the empty
// line only while the draft is empty and the chat can write; typing, attaching or sending hides them
// (the draft is no longer empty, and a sent first message fills the stream).
import { View } from "nsh";
import { Button } from "../../ui";
import { attachComposerFile, insertComposerTrigger, openComposerModelPicker } from "../composer";

export function EmptySessionStarters(props: { hostId: string; sessionId: string }) {
  const { hostId, sessionId } = props;
  return (
    <View class="w-64 max-w-full items-start gap-1" testID="empty-session-starters">
      <Button variant="ghost" leftIcon="paperclip" onPress={() => attachComposerFile(hostId, sessionId)} testID="empty-starter-attach">
        Attach a file
      </Button>
      <Button variant="ghost" leftIcon="cpu" onPress={() => openComposerModelPicker(hostId, sessionId)} testID="empty-starter-model">
        Choose model
      </Button>
      <Button variant="ghost" leftIcon="terminal" onPress={() => insertComposerTrigger(hostId, sessionId, "/")} testID="empty-starter-commands">
        / Commands
      </Button>
    </View>
  );
}
