// One Inbox item. An approval and a question are answered in place with Hoorse's own cards; a finished turn shows its
// reply with Mark read. Each row names its agent, and the name opens the agent's conversation.
import { PRESS_SLOP } from "../dashboard/card";
import { signal, View } from "nsh";
import { describeCompactTimeAgo, errorMessage, type HostStore } from "../../core";
import { formDraftSlot } from "../../features/timeline/cards/form-drafts";
import { PermissionRequestCard } from "../../features/timeline/cards/permission-card";
import { QuestionFormCard } from "../../features/timeline/cards/question-form-card";
import { Button, Pressable, UiText } from "../../ui";
import { agentKey } from "../agents/types";
import { AgentIcon } from "../agents/icon";
import { openAgentSession } from "../agents/open";
import { trustmeAgents } from "../agents/store";
import type { InboxItem } from "./model";

type Approval = Extract<InboxItem, { kind: "approval" }>;
type Question = Extract<InboxItem, { kind: "question" }>;
type Notice = Extract<InboxItem, { kind: "notice" }>;

const KIND_LABEL = { approval: "Approval", question: "Question", notice: "Ready to review" } as const;

export function InboxRow(props: { host: HostStore; item: InboxItem }) {
  const failure = signal<string | null>(null);
  const item = () => props.item;
  const agent = () => item().agent;
  const open = () => {
    failure.set(null);
    openAgentSession(props.host, agent()).catch((error: unknown) => failure.set(errorMessage(error)));
  };
  const writable = () => props.host.connected();
  return (
    <View class="gap-2 border-b border-border px-4 py-3" testID={"trustme-inbox-" + itemTestID(item())}>
      <Pressable
        role="button"
        accessibilityLabel={agent().name + ", " + KIND_LABEL[item().kind]}
        class="flex-row items-center gap-2 active:opacity-80"
        onPress={() => open()}
      >
        <AgentIcon agent={agent()} state={item().kind === "notice" ? "attention" : "needs_input"} size={24} />
        <UiText size="sm" weight="medium" numberOfLines={1} class="min-w-0 flex-1">
          {agent().name}
        </UiText>
        <UiText size="xs" color="foreground-muted">
          {KIND_LABEL[item().kind]}
        </UiText>
      </Pressable>
      <If when={approvalOf(item())}>
        {(value) => (
          <PermissionRequestCard
            request={value().request}
            host={props.host}
            messages={() => []}
            writable={writable()}
          />
        )}
      </If>
      <If when={questionOf(item())}>
        {(value) => (
          <QuestionFormCard
            form={value().form}
            host={props.host}
            draft={formDraftSlot(props.host.id, value().form)}
            writable={writable()}
          />
        )}
      </If>
      <If when={noticeOf(item())}>{(value) => <NoticeBody notice={value()} host={props.host} />}</If>
      <If when={failure()}>
        {(message) => (
          <UiText size="sm" color="destructive-text">
            {message()}
          </UiText>
        )}
      </If>
    </View>
  );
}

function NoticeBody(props: { host: HostStore; notice: Notice }) {
  const failure = signal<string | null>(null);
  const markRead = () => {
    failure.set(null);
    trustmeAgents(props.host)
      .read(props.notice.agent.directory)
      .catch((error: unknown) => failure.set(errorMessage(error)));
  };
  return (
    <View class="flex-row items-end gap-3">
      <View class="min-w-0 flex-1 gap-1">
        <UiText size="sm" color="foreground-muted" numberOfLines={3}>
          {props.notice.text}
        </UiText>
        <UiText size="xs" color="foreground-muted">
          {describeCompactTimeAgo(props.notice.time).label}
        </UiText>
      </View>
      <Button
        hitSlop={PRESS_SLOP}
        size="sm"
        variant="ghost"
        testID={"trustme-inbox-read-" + props.notice.agent.directory.split("/").pop()}
        onPress={() => markRead()}
      >
        Mark read
      </Button>
      <If when={failure()}>
        {(message) => (
          <UiText size="sm" color="destructive-text">
            {message()}
          </UiText>
        )}
      </If>
    </View>
  );
}

/** The row's test id tail: the request, form or agent id. */
function itemTestID(item: InboxItem): string {
  if (item.kind === "approval") return "approval-" + item.request.id;
  if (item.kind === "question") return "question-" + item.form.id;
  return "notice-" + agentKey(item.agent);
}

function approvalOf(item: InboxItem): Approval | undefined {
  return item.kind === "approval" ? item : undefined;
}
function questionOf(item: InboxItem): Question | undefined {
  return item.kind === "question" ? item : undefined;
}
function noticeOf(item: InboxItem): Notice | undefined {
  return item.kind === "notice" ? item : undefined;
}
