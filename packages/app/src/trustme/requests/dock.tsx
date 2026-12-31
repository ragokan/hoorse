// The chat's requests and questions, above its message field (the shared ComposerDockSlot; the transcript leaves them to it
// when the coding tools are off). A long request scrolls: whoever answers has passed what it says to reach the buttons.
import { cleanup, Scroll, View, windowSize } from "nsh";
import type { ComposerDockSlotProps } from "../../app/layout/slots";
import { useCore, type HostStore } from "../../core";
import { trustmeAgents } from "../agents/store";
import { QuestionCard, RequestCard } from "./card";

/** The share of the window the requests may take: the chat stays readable above them. */
const MAX_SHARE = 0.62;

export function ChatRequests(props: ComposerDockSlotProps) {
  const core = useCore();
  return <If when={core.host(props.hostId)}>{(host) => <Requests host={host()} sessionId={props.sessionId} directory={props.directory} />}</If>;
}

function Requests(props: { host: HostStore; sessionId: string; directory: string | undefined }) {
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const permissions = () => props.host.sessionPermissions(props.sessionId);
  const forms = () => [...props.host.globalForms(), ...props.host.sessionForms(props.sessionId)];
  return (
    <If when={permissions().length + forms().length > 0}>
      <Scroll class="min-h-0" style={{ maxHeight: Math.round(windowSize().height * MAX_SHARE) }} keyboardShouldPersistTaps="handled" testID="trustme-chat-requests">
        <View class="gap-2">
          <Each of={[...permissions()]} key={(request) => request.id}>
            {(request) => <RequestCard host={props.host} agentName={agents.find(props.directory)?.name ?? "This helper"} request={request()} writable={props.host.connected()} />}
          </Each>
          <Each of={forms()} key={(form) => form.id}>
            {(form) => <QuestionCard host={props.host} form={form()} writable={props.host.connected()} />}
          </Each>
        </View>
      </Scroll>
    </If>
  );
}