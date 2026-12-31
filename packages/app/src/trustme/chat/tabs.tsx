// The agent's chats as tabs under the chat header (wide layouts): "Chat" for the main conversation first, then the extra
// chats in the order they started, and "+" to start one in the agent's folder. A tab's close archives its chat, which then
// lists under the clock at the row's end (Past chats); the trash before the clock clears the chat on screen.
import { View } from "nsh";
import type { HostStore, SessionInfo } from "../../core";
import { cx, IconButton, Pressable, type StatusBucket, UiText } from "../../ui";
import { ChatStateMark } from "../agents/icon";
import { agentStateLabel } from "../agents/status";
import type { AgentView } from "../agents/types";
import { chatTitle } from "./model";

export interface ChatTabsProps {
  host: HostStore;
  /** Whose chats these are: each extra chat's state is its face. */
  agent: () => AgentView | undefined;
  /** The session on screen. */
  sessionId: () => string;
  /** The main conversation is the selected tab (its own tab is labelled "Chat"). */
  mainSelected: () => boolean;
  chats: () => SessionInfo[];
  starting: () => boolean;
  onMain: () => void;
  onOpen: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onStart: () => void;
  onPast: () => void;
  /** Clear chat is offered: the chat on screen is live and the host connected. */
  canClear: () => boolean;
  onClear: () => void;
}

/** The tab row: 36 tall, `surface0`, a bottom border; each tab's press area is 28 pt on the desktop. */
export function ChatTabs(props: ChatTabsProps) {
  return (
    <View class="h-9 shrink-0 flex-row items-center gap-1 border-b border-border bg-surface0 px-3" testID="trustme-chat-tabs">
      <ChatTab label="Chat" pinned selected={props.mainSelected} onPress={props.onMain} testID="trustme-chat-tab-main" />
      <Each of={props.chats()} key={(chat) => chat.id}>
        {(chat) => (
          <ChatTab
            label={chatTitle(chat())}
            selected={() => props.sessionId() === chat().id}
            agent={props.agent}
            bucket={() => (props.host.connected() ? props.host.sessionStatusModel(chat().id).bucket : "unknown")}
            onPress={() => props.onOpen(chat().id)}
            onClose={() => props.onClose(chat().id)}
            testID={"trustme-chat-tab-" + chat().id}
          />
        )}
      </Each>
      <IconButton
        icon="plus"
        size="small"
        accessibilityLabel="New chat"
        tooltip="New chat"
        disabled={props.starting()}
        testID="trustme-chat-new"
        onPress={props.onStart}
      />
      <View class="ml-auto shrink-0 flex-row items-center gap-1">
        <IconButton
          icon="trash"
          size="small"
          accessibilityLabel="Clear chat"
          tooltip="Clear chat"
          disabled={!props.canClear()}
          testID="trustme-chat-clear"
          onPress={props.onClear}
        />
        <IconButton
          icon="rotate-ccw-clock"
          size="small"
          accessibilityLabel="Past chats"
          tooltip="Past chats"
          testID="trustme-chat-past"
          onPress={props.onPast}
        />
      </View>
    </View>
  );
}

function ChatTab(props: {
  label: string;
  /** The main conversation's tab keeps its width when the row is full. */
  pinned?: boolean;
  selected: () => boolean;
  agent?: () => AgentView | undefined;
  bucket?: () => StatusBucket;
  onPress: () => void;
  onClose?: () => void;
  testID: string;
}) {
  const fit = props.pinned ? "shrink-0" : "min-w-0 shrink";
  return (
    <View class={cx("h-7 flex-row items-center rounded-(--radius-small)", fit, props.selected() ? "bg-surface2" : "hover:bg-surface1")}>
      <Pressable
        role="tab"
        accessibilityLabel={props.bucket ? props.label + ", " + agentStateLabel(props.bucket()) : props.label}
        accessibilityState={{ selected: props.selected() }}
        class={cx("h-7 flex-row items-center gap-2 pl-2.5 pr-1.5", fit)}
        onPress={props.onPress}
        testID={props.testID}
      >
        {props.bucket ? <ChatStateMark agent={props.agent?.()} state={props.bucket()} size={18} /> : null}
        <UiText size="sm" weight="book" color={props.selected() ? "foreground" : "foreground-muted"} numberOfLines={1} class="min-w-0 shrink">
          {props.label}
        </UiText>
      </Pressable>
      {props.onClose ? (
        <IconButton icon="x" size="small" accessibilityLabel={"Close " + props.label} testID={props.testID + "-close"} onPress={props.onClose} />
      ) : null}
    </View>
  );
}
