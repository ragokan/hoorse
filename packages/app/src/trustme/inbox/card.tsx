// The Inbox card on the Dashboard: the first items, answered in place; the Inbox view has them all.
import { View } from "nsh";
import type { HostStore } from "../../core";
import { DashCard, Quiet } from "../dashboard/card";
import { InboxRow } from "./items";
import type { InboxItem } from "./model";
import { openInbox } from "./open";

/** The rows the home page shows before "more in the Inbox": a typical day's approvals, questions and replies. */
export const HOME_INBOX_ROWS = 6;

export function InboxCard(props: { host: HostStore; items: () => InboxItem[] }) {
  const shown = () => props.items().slice(0, HOME_INBOX_ROWS);
  const hidden = () => props.items().length - shown().length;
  return (
    <DashCard
      title={"Inbox (" + props.items().length + ")"}
      testID="trustme-inbox-card"
      action={{ label: "Open inbox", testID: "trustme-inbox-open", onPress: () => openInbox() }}
    >
      <If when={props.items().length > 0} else={<Quiet testID="trustme-inbox-empty">Nothing is waiting for you.</Quiet>}>
        <View>
          <Each of={shown()} key={(item) => item.key}>
            {(item) => <InboxRow host={props.host} item={item()} />}
          </Each>
        </View>
        <If when={hidden() > 0}>
          <View class="px-4">
            <Quiet testID="trustme-inbox-more">{hidden() + " more in the Inbox"}</Quiet>
          </View>
        </If>
      </If>
    </DashCard>
  );
}
