// What waits on the person, on the Dashboard: whose it is, and the request itself with its answers (requests/card.tsx), or a
// finished reply with Mark read. The agent's face and name open its chat.
import { signal, View } from "nsh";
import { errorMessage, type HostStore } from "../../core";
import { Alert, Button, Pressable, UiText } from "../../ui";
import { AgentIcon } from "../agents/icon";
import { openWaiting } from "../agents/open";
import { agentState, agentStateLabel } from "../agents/status";
import { trustmeAgents } from "../agents/store";
import { agentKey, readersLine } from "../agents/types";
import { trustmePeople } from "../people/store";
import { QuestionCard, RequestCard } from "../requests/card";
import type { InboxItem } from "./model";

export function WaitingItem(props: { host: HostStore; item: InboxItem }) {
  const failure = signal<string | null>(null);
  const agent = () => props.item.agent;
  const attempt = (work: Promise<unknown>) => {
    failure.set(null);
    work.catch((error: unknown) => failure.set(errorMessage(error)));
  };
  const of = <K extends InboxItem["kind"]>(kind: K) => (props.item.kind === kind ? (props.item as Extract<InboxItem, { kind: K }>) : undefined);
  const says = () => [agentStateLabel(agentState(props.host, agent())), readersLine(agent(), trustmePeople(props.host).data())].filter(Boolean).map((part) => part + ".").join(" ");
  return (
    <View class="gap-2.5" testID={"trustme-waiting-" + agentKey(agent())}>
      <Pressable
        role="button"
        accessibilityLabel={"Open " + agent().name + ". " + says()}
        class="flex-row items-center gap-3 self-start active:opacity-80"
        testID={"trustme-waiting-open-" + agentKey(agent())}
        onPress={() => attempt(openWaiting(props.host, agent(), props.item))}
      >
        <AgentIcon agent={agent()} state={agentState(props.host, agent())} size={44} />
        <View class="min-w-0 shrink">
          <UiText size="lg" leading="lg" weight="semibold">
            {agent().name}
          </UiText>
          <UiText size="base" leading="base" color="foreground-muted">
            {says()}
          </UiText>
        </View>
      </Pressable>
      <If when={of("approval")}>
        {(item) => <RequestCard host={props.host} agentName={agent().name} request={item().request} writable={props.host.connected()} />}
      </If>
      <If when={of("question")}>{(item) => <QuestionCard host={props.host} agentName={agent().name} form={item().form} writable={props.host.connected()} />}</If>
      <If when={of("notice")}>
        {(item) => (
          <View class="items-start gap-3 rounded-(--radius-container) border border-border bg-surface1 p-4">
            <UiText size="lg" leading="lg" weight="medium" selectable>
              {item().text}
            </UiText>
            <Button
              variant="outline"
              leftIcon="check"
              disabled={!props.host.connected()}
              testID={"trustme-inbox-read-" + agentKey(agent())}
              onPress={() => attempt(trustmeAgents(props.host).read(agent().directory))}
            >
              Mark read
            </Button>
          </View>
        )}
      </If>
      <If when={failure()}>{(message) => <Alert variant="error" description={message()} />}</If>
    </View>
  );
}