// "Chats and files", behind the chat header's button: everything of an agent that is not the chat on screen. Its main chat and
// extra chats (each with a close), New chat and Clear chat, its past chats (closed or imported ones, opened read only), and
// its folder as Hoorse's read-only explorer. A file opens in the same dialog with a way back; nothing here changes a file.
import { effect, type JSX, signal, View } from "nsh";
import { isAndroid, useBack } from "../../app";
import type { HostStore, SessionInfo } from "../../core";
import { FileExplorerPane, FilePane } from "../../features/files";
import { Button, Dialog, Icon, IconButton, Pressable, type StatusBucket, UiText } from "../../ui";
import { ChatStateMark } from "../agents/icon";
import { agentStateLabel } from "../agents/status";
import type { AgentView } from "../agents/types";
import { chatTitle, pastChatDate } from "./model";

/** The past chats shown before "Show all": an agent can have years of them. */
const PAST_ROWS = 5;

export interface ChatsAndFilesProps {
  host: HostStore;
  directory: string;
  /** Whose chats these are: each chat's state is its face. */
  agent: () => AgentView | undefined;
  agentName: () => string;
  open: () => boolean;
  onClose: () => void;
  /** The session on screen: its row shows the check. */
  sessionId: () => string;
  chats: () => SessionInfo[];
  starting: () => boolean;
  onMain: () => void;
  onOpen: (sessionId: string) => void;
  onCloseChat: (sessionId: string) => void;
  onStart: () => void;
  pastChats: () => SessionInfo[];
  /** The host's archive is being read (nothing listed yet), or that read failed. */
  pastLoading: () => boolean;
  pastFailed: () => boolean;
  onOpenPast: (sessionId: string) => void;
  /** Clear chat is offered: the chat on screen is live and the host connected. */
  canClear: () => boolean;
  onClear: () => void;
}

export function ChatsAndFiles(props: ChatsAndFilesProps) {
  // null: the chats; "": the folder; else the file on show.
  const file = signal<string | null>(null);
  const allPast = signal(false);
  const scope = () => ({ hostId: props.host.id, folder: props.directory, sessionId: null });
  const mainId = () => props.agent()?.mainSessionId;
  const past = () => (allPast() ? props.pastChats() : props.pastChats().slice(0, PAST_ROWS));
  const pastNote = () => {
    if (props.pastChats().length) return null;
    if (props.pastFailed()) return "Couldn’t load the past chats.";
    return props.pastLoading() ? "Loading…" : "A chat you close shows here.";
  };
  const back = () => file.set(file() ? "" : null);
  const reset = () => {
    file.set(null);
    allPast.set(false);
  };
  return (
    <Dialog
      open={props.open()}
      onClose={() => {
        reset();
        props.onClose();
      }}
      onDismiss={reset}
      title={file() ? file()!.split("/").filter(Boolean).at(-1)! : file() === "" ? "Files" : "Chats and files"}
      subtitle={props.agentName()}
      actions={
        file() === null ? undefined : (
          <IconButton icon="chevron-left" accessibilityLabel={file() ? "Back to files" : "Back to chats"} testID="trustme-files-back" onPress={back} />
        )
      }
      scroll={file() === null}
      {...(file() === null ? {} : { height: 600 })}
      maxWidth={file() === null ? 480 : 640}
      testID="trustme-more-dialog"
    >
      <If
        when={file() === null}
        else={
          <View class="min-h-0 flex-1" testID="trustme-files">
            <TakesBack step={back} />
            <If when={file()} else={<FileExplorerPane scope={scope()} active={props.open} onOpenFile={(path) => file.set(path)} />}>
              {(path) => <FilePane scope={scope()} target={() => ({ kind: "file" as const, path: path() })} active={props.open} />}
            </If>
          </View>
        }
      >
        <View class="gap-5">
          <Section title="Chats">
            <ChatRow
              label="Main chat"
              selected={props.sessionId() === mainId()}
              agent={props.agent()}
              bucket={() => (props.host.connected() && mainId() ? props.host.sessionStatusModel(mainId()!).bucket : "idle")}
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
            <View class="flex-row flex-wrap gap-2 px-3 pt-1">
              <Button variant="outline" size="sm" leftIcon="plus" disabled={props.starting() || !props.host.connected()} testID="trustme-chats-new" onPress={props.onStart}>
                New chat
              </Button>
              <Button variant="outline" size="sm" leftIcon="trash" disabled={!props.canClear()} testID="trustme-chats-clear" onPress={props.onClear}>
                Clear this chat
              </Button>
            </View>
          </Section>
          <Section title="Files">
            <Pressable
              role="button"
              class="min-h-11 flex-row items-center gap-3 rounded-(--radius-control) px-3 hover:bg-surface2"
              testID="trustme-chat-files"
              accessibilityLabel={"Look through " + props.agentName() + "’s files"}
              onPress={() => file.set("")}
            >
              <Icon name="files" size={18} color="foreground-muted" />
              <UiText size="lg" class="min-w-0 flex-1">
                Look through its files
              </UiText>
              <Icon name="chevron-right" size={16} color="foreground-muted" />
            </Pressable>
          </Section>
          <Section title="Past chats">
            <Each of={past()} key={(chat) => chat.id}>
              {(chat) => <PastChatRow chat={chat()} selected={props.sessionId() === chat().id} onPress={() => props.onOpenPast(chat().id)} />}
            </Each>
            <If when={pastNote()}>
              {(note) => (
                <UiText size="base" color="foreground-muted" class="px-3 py-1" testID="trustme-past-chats-empty">
                  {note()}
                </UiText>
              )}
            </If>
            <If when={past().length < props.pastChats().length}>
              <Button variant="ghost" size="sm" class="self-start" testID="trustme-past-chats-all" onPress={() => allPast.set(true)}>
                {"Show all " + props.pastChats().length}
              </Button>
            </If>
          </Section>
        </View>
      </If>
    </Dialog>
  );
}

/** Android's Back does `step` while this is mounted, in place of closing the dialog around it. */
function TakesBack(props: { step: () => void }): JSX.Element {
  const take = useBack();
  effect(() => (isAndroid ? take(() => props.step()) : undefined));
  return null;
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <View class="gap-1">
      <UiText size="base" color="foreground-muted" role="header" class="px-3">
        {props.title}
      </UiText>
      {props.children}
    </View>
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
        <UiText size="lg" weight={props.selected ? "medium" : "book"} numberOfLines={1} class="min-w-0 shrink">
          {props.label}
        </UiText>
        {props.selected ? <Icon name="check" size={16} color="foreground-muted" /> : null}
      </Pressable>
      {props.onClose ? <IconButton icon="x" accessibilityLabel={"Close " + props.label} testID={props.testID + "-close"} onPress={props.onClose} /> : null}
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
      <UiText size="lg" weight={props.selected ? "medium" : "book"} numberOfLines={1} class="min-w-0 flex-1">
        {label()}
      </UiText>
      <UiText size="base" color="foreground-muted" class="shrink-0">
        {pastChatDate(props.chat)}
      </UiText>
    </Pressable>
  );
}
