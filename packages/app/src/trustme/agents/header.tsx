// The agent's chat header (Trustme's session header, features/session/header.tsx): the agent's face and name, the
// chat's title ("Chat" for the main conversation), Files and Settings, and the agent's chats: tabs in wide layouts, a
// chats sheet on a phone. Past chats (archived ones) open read only; the host's archive is read when they are asked for. No editor, side panel or other coding chrome. The folder screen keeps the agent's face
// in the workspace header slot (AgentHeaderLeading).
import { cleanup, computed, signal, View } from "nsh";
import {
  CompactHeader,
  isCompact,
  navigate,
  ScreenHeader,
  ScreenTitle,
  type SessionChatHeaderProps,
  SidebarMenuToggle,
  WorkspaceHeaderLeadingSlot,
} from "../../app";
import { type HostStore, type SessionInfo, useCore } from "../../core";
import { archivedLoadState, ensureArchived } from "../../features/history/archived";
import { Button, IconButton, toast, UiText } from "../../ui";
import { clearChat, closeChat, openMainChat, startChat } from "../chat/actions";
import { ChatsDialog } from "../chat/chats-dialog";
import { FilesDialog } from "../chat/files";
import { agentChats, chatTitle, folderName, pastChats } from "../chat/model";
import { PastChatsDialog } from "../chat/past-chats";
import { openAgentSettings } from "./settings";
import { ChatTabs } from "../chat/tabs";
import { AgentIcon } from "./icon";
import { agentState } from "./status";
import { trustmeAgents } from "./store";
import type { AgentView } from "./types";

/** What both layouts show and do, built once from the session screen's props. */
interface ChatHeaderModel {
  host: HostStore;
  hostId: string;
  sessionId: string;
  agent: () => AgentView | undefined;
  name: () => string;
  subtitle: () => string;
  chats: () => SessionInfo[];
  mainSelected: () => boolean;
  starting: () => boolean;
  onMain: () => void;
  onNew: () => void;
  onOpen: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onFiles: () => void;
  onSettings: () => void;
  onChats: () => void;
  /** Opens the past chats list (the tab row's clock). */
  onPast: () => void;
  canClear: () => boolean;
  /** Deletes every message of the chat on screen, after asking. */
  onClear: () => void;
}

export function AgentChatHeader(props: SessionChatHeaderProps) {
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const directory = () => props.scope()?.folder ?? props.info()?.location.directory ?? "";
  const agent = () => agents.find(directory());
  const mainSessionId = () => agent()?.mainSessionId;
  const starting = signal(false);
  const clearing = signal(false);
  const filesOpen = signal(false);
  const chatsOpen = signal(false);
  const pastOpen = signal(false);
  const past = () => pastChats(props.host.archivedSessions(), directory(), mainSessionId());
  const openPast = (sessionId: string) => navigate({ kind: "session", hostId: props.hostId, sessionId, archived: true });
  const chats = () => agentChats(props.host.sessions(), directory(), { mainSessionId: mainSessionId(), current: props.info() });
  const onNew = () => {
    if (starting()) return;
    starting.set(true);
    void attempt(() => startChat(props.host, directory())).finally(() => starting.set(false));
  };
  const name = () => agent()?.name ?? folderName(directory());
  const onClear = () => {
    if (clearing()) return;
    clearing.set(true);
    void attempt(() => clearChat(props.host, props.sessionId, name())).finally(() => clearing.set(false));
  };
  const model: ChatHeaderModel = {
    host: props.host,
    hostId: props.hostId,
    sessionId: props.sessionId,
    agent,
    name,
    subtitle: () => (mainSessionId() === props.sessionId ? "Chat" : chatTitle(props.info())),
    chats,
    mainSelected: () => mainSessionId() === props.sessionId,
    starting: () => starting(),
    onMain: () => void attempt(() => openMainChat(props.host, directory())),
    onNew,
    onOpen: (sessionId) => navigate({ kind: "session", hostId: props.hostId, sessionId }),
    onClose: (sessionId) =>
      void attempt(() => closeChat(props.host, directory(), sessionId, sessionId === props.sessionId)),
    onFiles: () => filesOpen.set(true),
    onSettings: () => openAgentSettings(props.host, directory()),
    onChats: () => {
      void ensureArchived(props.host);
      chatsOpen.set(true);
    },
    onPast: () => {
      void ensureArchived(props.host);
      pastOpen.set(true);
    },
    canClear: () => !clearing() && props.host.connected() && !props.info()?.time.archived,
    onClear,
  };
  return (
    <>
      <If when={!isCompact()} else={<CompactChatHeader model={model} />}>
        <WideChatHeader model={model} />
      </If>
      <FilesDialog host={props.host} directory={directory()} open={filesOpen} onClose={() => filesOpen.set(false)} onDismiss={() => undefined} />
      <ChatsDialog
        host={props.host}
        agent={agent}
        open={chatsOpen}
        onClose={() => chatsOpen.set(false)}
        onDismiss={() => undefined}
        agentName={model.name}
        sessionId={() => props.sessionId}
        mainSessionId={mainSessionId}
        chats={chats}
        starting={model.starting}
        onMain={() => {
          chatsOpen.set(false);
          model.onMain();
        }}
        onOpen={(sessionId) => {
          chatsOpen.set(false);
          model.onOpen(sessionId);
        }}
        onCloseChat={model.onClose}
        onStart={model.onNew}
        pastChats={past}
        onOpenPast={(sessionId) => {
          chatsOpen.set(false);
          openPast(sessionId);
        }}
        canClear={model.canClear}
        onClear={() => {
          chatsOpen.set(false);
          model.onClear();
        }}
      />
      <PastChatsDialog
        open={pastOpen}
        onClose={() => pastOpen.set(false)}
        onDismiss={() => undefined}
        agentName={model.name}
        chats={past}
        loading={() => archivedLoadState(props.host.id).loading || props.host.archivedSessions() === undefined}
        failed={() => archivedLoadState(props.host.id).error !== null}
        sessionId={() => props.sessionId}
        onOpen={(sessionId) => {
          pastOpen.set(false);
          openPast(sessionId);
        }}
      />
    </>
  );
}

/** A failure the person sees as a toast: the daemon's message when it has one. */
function attempt(task: () => Promise<unknown>): Promise<void> {
  return task().then(
    () => undefined,
    (error: unknown) => {
      toast.error(error instanceof Error && error.message ? error.message : "Couldn't change the chat");
    },
  );
}

function WideChatHeader(props: { model: ChatHeaderModel }) {
  const m = props.model;
  return (
    <View class="shrink-0" testID="trustme-chat-header">
      <ScreenHeader
        testID="session-header"
        left={
          <>
            <SidebarMenuToggle />
            <View class="min-w-0 shrink flex-row items-center gap-2 overflow-hidden">
              <If when={m.agent()}>{(agent) => <View testID="workspace-header-agent-icon"><AgentIcon agent={agent()} state={agentState(m.host, agent())} size={24} /></View>}</If>
              <ScreenTitle testID="workspace-header-title">{m.name()}</ScreenTitle>
              <UiText size="base" weight="book" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink" testID="workspace-header-subtitle">
                {m.subtitle()}
              </UiText>
            </View>
          </>
        }
        right={
          <View class="flex-row items-center gap-1">
            <Button variant="ghost" size="sm" leftIcon="files" testID="trustme-chat-files" onPress={m.onFiles}>
              Files
            </Button>
            <Button variant="ghost" size="sm" leftIcon="settings" testID="trustme-chat-settings" onPress={m.onSettings}>
              Settings
            </Button>
          </View>
        }
      />
      <ChatTabs
        host={m.host}
        agent={m.agent}
        sessionId={() => m.sessionId}
        mainSelected={m.mainSelected}
        chats={m.chats}
        starting={m.starting}
        onMain={m.onMain}
        onOpen={m.onOpen}
        onClose={m.onClose}
        onStart={m.onNew}
        onPast={m.onPast}
        canClear={m.canClear}
        onClear={m.onClear}
      />
    </View>
  );
}

/** The phone header: the chats sheet is the chat icon, the Files and Settings icons follow it. */
function CompactChatHeader(props: { model: ChatHeaderModel }) {
  const m = props.model;
  return (
    <View testID="session-header">
      <CompactHeader
        navigation="menu"
        title={m.name()}
        titleTestID="workspace-header-title"
        leading={<If when={m.agent()}>{(agent) => <View testID="workspace-header-agent-icon"><AgentIcon agent={agent()} state={agentState(m.host, agent())} size={24} /></View>}</If>}
        subtitle={
          <UiText size="sm" weight="book" color="foreground-muted" numberOfLines={1} testID="workspace-header-subtitle">
            {m.subtitle()}
          </UiText>
        }
        actions={
          <>
            <IconButton icon="chat" accessibilityLabel="Chats" testID="trustme-chat-switch" onPress={m.onChats} />
            <IconButton icon="files" accessibilityLabel="Files" testID="trustme-chat-files" onPress={m.onFiles} />
            <IconButton icon="settings" accessibilityLabel="Settings" testID="trustme-chat-settings" onPress={m.onSettings} />
          </>
        }
      />
    </View>
  );
}

// The folder screen's header: the agent's face before its title (the workspace header slot, empty in Hoorse).
export function AgentHeaderLeading(props: { hostId: string; directory?: string }) {
  const core = useCore();
  const host = computed(() => core.host(props.hostId));
  return <If when={host()}>{(value) => <HeaderLeadingFor host={value()} directory={props.directory} />}</If>;
}

function HeaderLeadingFor(props: { host: HostStore; directory?: string }) {
  const store = trustmeAgents(props.host);
  cleanup(store.retain());
  const agent = () => store.find(props.directory);
  return (
    <If when={agent()}>
      {(value) => (
        <View class="items-center justify-center" testID="workspace-header-agent-icon">
          <AgentIcon agent={value()} state={agentState(props.host, value())} size={24} />
        </View>
      )}
    </If>
  );
}

export function registerHeaderLeading(): () => void {
  return WorkspaceHeaderLeadingSlot.register(AgentHeaderLeading);
}
