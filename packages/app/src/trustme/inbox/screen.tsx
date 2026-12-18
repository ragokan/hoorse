// The full Inbox: every item for the caller's visible agents, under the Dashboard's back link.
import { View } from "nsh";
import type { HostStore } from "../../core";
import { UiText } from "../../ui";
import { BackToDashboard, Quiet } from "../dashboard/card";
import { emptyInboxText } from "./card";
import { InboxRow } from "./items";
import type { InboxItem } from "./model";

export function InboxScreen(props: { host: HostStore; items: () => InboxItem[] }) {
  return (
    <View class="gap-3" testID="trustme-inbox">
      <BackToDashboard />
      <View class="gap-1">
        <UiText size="xl" weight="semibold" role="header" testID="trustme-inbox-title">
          Inbox
        </UiText>
        <Quiet>Approvals and questions from your agents, and finished turns to review.</Quiet>
      </View>
      <If
        when={props.items().length > 0}
        else={<Quiet testID="trustme-inbox-empty">{emptyInboxText(props.host)}</Quiet>}
      >
        <View class="overflow-hidden rounded-(--radius-container) border border-border bg-surface1" testID="trustme-inbox-list">
          <Each of={props.items()} key={(item) => item.key}>
            {(item) => <InboxRow host={props.host} item={item()} />}
          </Each>
        </View>
      </If>
    </View>
  );
}
