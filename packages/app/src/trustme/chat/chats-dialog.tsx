// The chat switcher on a phone (the header's subtitle opens it): the agent's main conversation and its extra chats,
// each row 44 pt, a close on the extra chats, and "New chat" at the foot.
import { View } from "nsh";
import type { HostStore, SessionInfo } from "../../core";
import { Button, Dialog, Icon, IconButton, Pressable, type StatusBucket, StatusIndicator, UiText } from "../../ui";
import { chatTitle } from "./model";

export interface ChatsDialogProps {
  host: HostStore;
  open: () => boolean;
  onClose: () => void;
  onDismiss: () => void;
  /** The agent's name, under the title. */
  agentName: () => string;
  sessionId: () => string;
  mainSessionId: () => string | undefined;
  chats: () => SessionInfo[];
  starting: () => boolean;
  onMain: () => void;
  onOpen: (sessionId: string) => void;
  onCloseChat: (sessionId: string) => void;
  onStart: () => void;
}

export function ChatsDialog(props: ChatsDialogProps) {
  return (
    <Dialog
      open={props.open()}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title="Chats"
      subtitle={props.agentName()}
      footerAlign="stack"
      footer={
        <Button variant="secondary" leftIcon="plus" disabled={props.starting()} testID="trustme-chats-new" onPress={props.onStart}>
          New chat
        </Button>
      }
      testID="trustme-chats-dialog"
    >
      <View class="gap-1">
        <ChatRow
          label="Chat"
          selected={props.sessionId() === props.mainSessionId()}
          bucket={() => (props.host.connected() && props.mainSessionId() ? props.host.sessionStatusModel(props.mainSessionId()!).bucket : "idle")}
          onPress={props.onMain}
          testID="trustme-chats-main"
        />
        <Each of={props.chats()} key={(chat) => chat.id}>
          {(chat) => (
            <ChatRow
              label={chatTitle(chat())}
              selected={props.sessionId() === chat().id}
              bucket={() => (props.host.connected() ? props.host.sessionStatusModel(chat().id).bucket : "unknown")}
              onPress={() => props.onOpen(chat().id)}
              onClose={() => props.onCloseChat(chat().id)}
              testID={"trustme-chats-" + chat().id}
            />
          )}
        </Each>
      </View>
    </Dialog>
  );
}

function ChatRow(props: {
  label: string;
  selected: boolean;
  bucket: () => StatusBucket;
  onPress: () => void;
  onClose?: () => void;
  testID: string;
}) {
  return (
    <View class="min-h-11 flex-row items-center rounded-lg" testID={props.testID}>
      <Pressable
        role="button"
        accessibilityLabel={props.label}
        accessibilityState={{ selected: props.selected }}
        class="min-h-11 min-w-0 flex-1 flex-row items-center gap-3 rounded-lg px-3 hover:bg-surface2 selected:bg-surface2"
        onPress={props.onPress}
      >
        <StatusIndicator bucket={props.bucket()} />
        <UiText size="base" weight={props.selected ? "medium" : "book"} numberOfLines={1} class="min-w-0 shrink">
          {props.label}
        </UiText>
        {props.selected ? <Icon name="check" size={16} color="foreground-muted" /> : null}
      </Pressable>
      {props.onClose ? <IconButton icon="x" accessibilityLabel={"Close " + props.label} testID={props.testID + "-close"} onPress={props.onClose} /> : null}
    </View>
  );
}
