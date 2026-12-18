// The Inbox card on the Dashboard: the first items, answered in place; the Inbox view has them all.
import { View } from "nsh";
import type { HostStore } from "../../core";
import { CardNote, DashCard } from "../dashboard/card";
import { InboxRow } from "./items";
import type { InboxItem } from "./model";
import { openInbox } from "./open";

/** An empty Inbox: online it means nothing waits; offline the host may hold requests the device has not seen. */
export function emptyInboxText(host: HostStore): string {
  return host.connected() ? "Nothing is waiting for you." : "Unknown while the host is offline.";
}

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
      <If
        when={props.items().length > 0}
        else={<CardNote testID="trustme-inbox-empty">{emptyInboxText(props.host)}</CardNote>}
      >
        <View>
          <Each of={shown()} key={(item) => item.key}>
            {(item) => <InboxRow host={props.host} item={item()} />}
          </Each>
        </View>
        <If when={hidden() > 0}>
          <CardNote testID="trustme-inbox-more">{hidden() + " more in the Inbox"}</CardNote>
        </If>
      </If>
    </DashCard>
  );
}
