// The chat switcher on a phone (the header's subtitle opens it): the agent's main conversation and its extra chats,
// each row 44 pt, a close on the extra chats, its past chats under them once the archive is read, and "New chat" and
// "Clear chat" (the chat on screen) at the foot.
import { View } from "nsh";
import type { HostStore, SessionInfo } from "../../core";
import { Button, Dialog, Icon, IconButton, Pressable, type StatusBucket, UiText } from "../../ui";
import { ChatStateMark } from "../agents/icon";
import { agentStateLabel } from "../agents/status";
import type { AgentView } from "../agents/types";
import { chatTitle } from "./model";
import { PastChatRows } from "./past-chats";

export interface ChatsDialogProps {
  host: HostStore;
  /** Whose chats these are: each chat's state is its face. */
  agent: () => AgentView | undefined;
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
  /** The agent's past chats (closed or imported), the latest first; the section shows when there are any. */
  pastChats: () => SessionInfo[];
  onOpenPast: (sessionId: string) => void;
  /** Clear chat is offered: the chat on screen is live and the host connected. */
  canClear: () => boolean;
  onClear: () => void;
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
        <>
          <Button variant="secondary" leftIcon="plus" disabled={props.starting()} testID="trustme-chats-new" onPress={props.onStart}>
            New chat
          </Button>
          <Button variant="secondary" leftIcon="trash" disabled={!props.canClear()} testID="trustme-chats-clear" onPress={props.onClear}>
            Clear chat
          </Button>
        </>
      }
      testID="trustme-chats-dialog"
    >
      <View class="gap-1">
        <ChatRow
          label="Chat"
          selected={props.sessionId() === props.mainSessionId()}
          agent={props.agent()}
          bucket={() => (props.host.connected() && props.mainSessionId() ? props.host.sessionStatusModel(props.mainSessionId()!).bucket : "idle")}
          onPress={props.onMain}
          testID="trustme-chats-main"
        />
        <Each of={props.chats()} key={(chat) => chat.id}>
          {(chat) => (
            <ChatRow
              label={chatTitle(chat())}
              selected={props.sessionId() === chat().id}
              agent={props.agent()}
              bucket={() => (props.host.connected() ? props.host.sessionStatusModel(chat().id).bucket : "unknown")}
              onPress={() => props.onOpen(chat().id)}
              onClose={() => props.onCloseChat(chat().id)}
              testID={"trustme-chats-" + chat().id}
            />
          )}
        </Each>
      </View>
      <If when={props.pastChats().length > 0}>
        <View class="mt-4 gap-1" testID="trustme-chats-past">
          <UiText size="sm" weight="medium" color="foreground-muted" class="px-3">
            Past chats
          </UiText>
          <PastChatRows chats={props.pastChats} sessionId={props.sessionId} onOpen={props.onOpenPast} />
        </View>
      </If>
    </Dialog>
  );
}

function ChatRow(props: {
  label: string;
  selected: boolean;
  agent: AgentView | undefined;
  bucket: () => StatusBucket;
  onPress: () => void;
  onClose?: () => void;
  testID: string;
}) {
  return (
    <View class="min-h-11 flex-row items-center rounded-(--radius-control)" testID={props.testID}>
      <Pressable
        role="button"
        accessibilityLabel={props.label + ", " + agentStateLabel(props.bucket())}
        accessibilityState={{ selected: props.selected }}
        class="min-h-11 min-w-0 flex-1 flex-row items-center gap-3 rounded-(--radius-control) px-3 hover:bg-surface2 selected:bg-surface2"
        onPress={props.onPress}
      >
        <ChatStateMark agent={props.agent} state={props.bucket()} size={20} />
        <UiText size="base" weight={props.selected ? "medium" : "book"} numberOfLines={1} class="min-w-0 shrink">
          {props.label}
        </UiText>
        {props.selected ? <Icon name="check" size={16} color="foreground-muted" /> : null}
      </Pressable>
      {props.onClose ? <IconButton icon="x" accessibilityLabel={"Close " + props.label} testID={props.testID + "-close"} onPress={props.onClose} /> : null}
    </View>
  );
}
