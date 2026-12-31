// The chat's requests and questions, its subagents' too, above its message field (the shared ComposerDockSlot; the
// transcript leaves them to it when the coding tools are off). The dock scrolls a long request (SessionScreen's
// `session-requests`): whoever answers has passed what it says to reach the buttons.
import { cleanup, View } from "nsh";
import type { ComposerDockSlotProps } from "../../app/layout/slots";
import { useCore, type HostStore } from "../../core";
import { chatOf } from "../agents/open";
import { trustmeAgents } from "../agents/store";
import { QuestionCard, RequestCard } from "./card";
import { trustmeRequests } from "./store";

export function ChatRequests(props: ComposerDockSlotProps) {
  const core = useCore();
  return <If when={core.host(props.hostId)}>{(host) => <Requests host={host()} sessionId={props.sessionId} directory={props.directory} />}</If>;
}

function Requests(props: { host: HostStore; sessionId: string; directory: string | undefined }) {
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const here = (sessionId: string) => sessionId === props.sessionId || chatOf(props.host, sessionId) === props.sessionId;
  const permissions = () => trustmeRequests(props.host).pending().filter((request) => here(request.sessionID));
  const forms = () => [...props.host.globalForms(), ...props.host.sessions().flatMap((session) => (here(session.id) ? props.host.sessionForms(session.id) : []))];
  const agentName = () => agents.find(props.directory)?.name ?? "This helper";
  return (
    <If when={permissions().length + forms().length > 0}>
      <View class="gap-2" testID="trustme-chat-requests">
        <Each of={[...permissions()]} key={(request) => request.id}>
          {(request) => <RequestCard host={props.host} agentName={agentName()} request={request()} writable={props.host.connected()} />}
        </Each>
        <Each of={forms()} key={(form) => form.id}>
          {(form) => <QuestionCard host={props.host} agentName={agentName()} form={form()} writable={props.host.connected()} />}
        </Each>
      </View>
    </If>
  );
}