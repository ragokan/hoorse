// The agent's chat header (Trustme's session header, features/session/header.tsx): the agent's face and name, who can read
// the chat (an extra chat shows its title there), then "Chats and files" (chat/more.tsx) and Settings, as icons on a phone.
// The folder screen keeps the agent's face in the workspace header slot (AgentHeaderLeading).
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
import { type HostStore, useCore } from "../../core";
import { archivedLoadState, ensureArchived } from "../../features/history/archived";
import { Button, IconButton, toast, UiText } from "../../ui";
import { clearChat, closeChat, openMainChat, startChat } from "../chat/actions";
import { ChatsAndFiles } from "../chat/more";
import { agentChats, chatTitle, folderName, pastChats } from "../chat/model";
import { openAgentSettings } from "./settings";
import { trustmePeople } from "../people/store";
import { AgentIcon } from "./icon";
import { agentState } from "./status";
import { trustmeAgents } from "./store";
import { readersLine, type AgentView } from "./types";

/** What both layouts show and do. */
interface ChatHeaderModel {
  host: HostStore;
  agent: () => AgentView | undefined;
  name: () => string;
  subtitle: () => string;
  onMore: () => void;
  onSettings: () => void;
}

export function AgentChatHeader(props: SessionChatHeaderProps) {
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const people = trustmePeople(props.host);
  cleanup(people.retain());
  const directory = () => props.scope()?.folder ?? props.info()?.location.directory ?? "";
  const agent = () => agents.find(directory());
  const mainSessionId = () => agent()?.mainSessionId;
  const starting = signal(false);
  const clearing = signal(false);
  const open = signal(false);
  const name = () => agent()?.name ?? folderName(directory());
  /** Closes the list first: what it opens is another screen or a dialog of its own. */
  const leave = (then: () => void) => {
    open.set(false);
    then();
  };
  const once = (busy: typeof starting, task: () => Promise<unknown>) => {
    if (busy()) return;
    busy.set(true);
    void attempt(task).finally(() => busy.set(false));
  };
  const readers = () => (agent() ? readersLine(agent()!, people.data()) : "");
  const model: ChatHeaderModel = {
    host: props.host,
    agent,
    name,
    // While the agent isn't known its main chat can't be told from another one: only the chat's title is.
    subtitle: () => (mainSessionId() === props.sessionId || !agent() ? readers() : chatTitle(props.info()) + (readers() && ". " + readers())),
    onMore: () => {
      void ensureArchived(props.host);
      open.set(true);
    },
    onSettings: () => openAgentSettings(props.host, directory()),
  };
  return (
    <>
      <If when={!isCompact()} else={<CompactChatHeader model={model} />}>
        <WideChatHeader model={model} />
      </If>
      <ChatsAndFiles
        host={props.host}
        directory={directory()}
        agent={agent}
        agentName={name}
        open={open}
        onClose={() => open.set(false)}
        sessionId={() => props.sessionId}
        chats={() => agentChats(props.host.sessions(), directory(), { mainSessionId: mainSessionId(), current: props.info() })}
        starting={starting}
        onMain={() => leave(() => void attempt(() => openMainChat(props.host, directory())))}
        onOpen={(sessionId) => leave(() => navigate({ kind: "session", hostId: props.hostId, sessionId }))}
        onCloseChat={(sessionId) => void attempt(() => closeChat(props.host, directory(), sessionId, sessionId === props.sessionId))}
        onStart={() => leave(() => once(starting, () => startChat(props.host, directory())))}
        pastChats={() => pastChats(props.host.archivedSessions(), directory(), mainSessionId())}
        pastLoading={() => archivedLoadState(props.host.id).loading || props.host.archivedSessions() === undefined}
        pastFailed={() => archivedLoadState(props.host.id).error !== null}
        onOpenPast={(sessionId) => leave(() => navigate({ kind: "session", hostId: props.hostId, sessionId, archived: true }))}
        canClear={() => !clearing() && props.host.connected() && !props.info()?.time.archived}
        onClear={() => leave(() => once(clearing, () => clearChat(props.host, props.sessionId, name())))}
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

/** The name over who can read the chat. */
function WideChatHeader(props: { model: ChatHeaderModel }) {
  const m = props.model;
  return (
    <View class="shrink-0" testID="trustme-chat-header">
      <ScreenHeader
        testID="session-header"
        left={
          <>
            <SidebarMenuToggle />
            <View class="min-w-0 shrink flex-row items-center gap-3 overflow-hidden">
              <If when={m.agent()}>{(agent) => <View testID="workspace-header-agent-icon"><AgentIcon agent={agent()} state={agentState(m.host, agent())} size={32} /></View>}</If>
              <View class="min-w-0 shrink">
                <ScreenTitle testID="workspace-header-title">{m.name()}</ScreenTitle>
                <UiText size="compact" leading="tight-compact" color="foreground-muted" numberOfLines={1} testID="workspace-header-subtitle">
                  {m.subtitle()}
                </UiText>
              </View>
            </View>
          </>
        }
        right={
          <View class="flex-row items-center gap-1">
            <Button variant="ghost" size="sm" labelSize="base" leftIcon="chat" testID="trustme-chat-more" onPress={m.onMore}>
              Chats and files
            </Button>
            <Button variant="ghost" size="sm" labelSize="base" leftIcon="settings" testID="trustme-chat-settings" onPress={m.onSettings}>
              Settings
            </Button>
          </View>
        }
      />
    </View>
  );
}

function CompactChatHeader(props: { model: ChatHeaderModel }) {
  const m = props.model;
  return (
    <View testID="session-header">
      <CompactHeader
        navigation="menu"
        title={m.name()}
        titleTestID="workspace-header-title"
        leading={<If when={m.agent()}>{(agent) => <View testID="workspace-header-agent-icon"><AgentIcon agent={agent()} state={agentState(m.host, agent())} size={32} /></View>}</If>}
        subtitle={
          <UiText size="compact" color="foreground-muted" numberOfLines={1} testID="workspace-header-subtitle">
            {m.subtitle()}
          </UiText>
        }
        actions={
          <>
            <IconButton icon="chat" accessibilityLabel="Chats and files" testID="trustme-chat-more" onPress={m.onMore} />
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
