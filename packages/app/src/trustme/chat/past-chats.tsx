// An agent's past chats: its closed chats and the earlier chats imported from the old Trustme, the latest first. Each row
// is 44 pt and opens the chat read only (History's archived open, `archived: true`), where Unarchive puts it back as
// a chat. The chats sheet lists them under its chats on a phone; the tab row's clock opens them as a dialog elsewhere.
import { View } from "nsh";
import type { SessionInfo } from "../../core";
import { Dialog, Icon, Pressable, UiText } from "../../ui";
import { chatTitle, pastChatDate } from "./model";

export interface PastChatRowsProps {
  chats: () => SessionInfo[];
  /** The session on screen: its row shows the check. */
  sessionId: () => string;
  onOpen: (sessionId: string) => void;
}

export function PastChatRows(props: PastChatRowsProps) {
  return (
    <View class="gap-1" testID="trustme-past-chats">
      <Each of={props.chats()} key={(chat) => chat.id}>
        {(chat) => (
          <PastChatRow chat={chat()} selected={props.sessionId() === chat().id} onPress={() => props.onOpen(chat().id)} />
        )}
      </Each>
    </View>
  );
}

function PastChatRow(props: { chat: SessionInfo; selected: boolean; onPress: () => void }) {
  const label = () => chatTitle(props.chat);
  return (
    <Pressable
      role="button"
      accessibilityLabel={label() + ", " + pastChatDate(props.chat)}
      accessibilityState={{ selected: props.selected }}
      class="min-h-11 min-w-0 flex-row items-center gap-3 rounded-(--radius-control) px-3 hover:bg-surface2 selected:bg-surface2"
      onPress={props.onPress}
      testID={"trustme-past-chat-" + props.chat.id}
    >
      <Icon name="rotate-ccw-clock" size={16} color="foreground-muted" />
      <UiText size="base" weight={props.selected ? "medium" : "book"} numberOfLines={1} class="min-w-0 flex-1">
        {label()}
      </UiText>
      <UiText size="sm" weight="book" color="foreground-muted" class="shrink-0">
        {pastChatDate(props.chat)}
      </UiText>
    </Pressable>
  );
}

export interface PastChatsDialogProps {
  open: () => boolean;
  onClose: () => void;
  onDismiss: () => void;
  agentName: () => string;
  chats: () => SessionInfo[];
  /** The host's archive is being read (nothing listed yet). */
  loading: () => boolean;
  /** The archive read failed. */
  failed: () => boolean;
  sessionId: () => string;
  onOpen: (sessionId: string) => void;
}

export function PastChatsDialog(props: PastChatsDialogProps) {
  return (
    <Dialog
      open={props.open()}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title="Past chats"
      subtitle={props.agentName()}
      maxWidth={480}
      testID="trustme-past-chats-dialog"
    >
      <If when={props.chats().length > 0} else={<PastChatsEmpty loading={props.loading()} failed={props.failed()} />}>
        <PastChatRows chats={props.chats} sessionId={props.sessionId} onOpen={props.onOpen} />
      </If>
    </Dialog>
  );
}

function PastChatsEmpty(props: { loading: boolean; failed: boolean }) {
  const text = () => {
    if (props.loading) return "Loading…";
    if (props.failed) return "Couldn't load the past chats.";
    return "No past chats yet. A chat you close shows here.";
  };
  return (
    <View class="min-h-11 justify-center px-3" testID="trustme-past-chats-empty">
      <UiText size="base" color="foreground-muted">
        {text()}
      </UiText>
    </View>
  );
}