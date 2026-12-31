// "Sent by <name>" above another person's message (the reader's own stands on their side already), from its `metadata.trustme.author` annotation (INTERFACES.md §4).
import { cleanup, computed, View } from "nsh";
import { UserMessageAuthorSlot } from "../../app";
import { useOptionalTimeline } from "../../features/timeline/view-state";
import { useCore, type HostStore } from "../../core";
import { UiText } from "../../ui";
import { PersonAvatar } from "./avatar";
import { trustmeHost } from "./host";
import { messageAuthor, personById, trustmePeople } from "./store";

/** Draws the author line when a message has one and the host/people list is known. */
export function TrustmeUserMessageAuthor(props: { metadata?: Record<string, unknown> }) {
  const env = useOptionalTimeline();
  const core = useCore();
  const target = computed(() => {
    const author = messageAuthor(props.metadata);
    const host = env?.host ?? trustmeHost(core);
    return author && host ? { host, author } : null;
  });
  return (
    <If when={target()}>
      {(value) => <AuthorLine host={value().host} author={value().author} />}
    </If>
  );
}

function AuthorLine(props: { host: HostStore; author: string }) {
  const store = trustmePeople(props.host);
  cleanup(store.retain());
  const person = () => personById(store.data(), props.author);
  const name = () => person()?.name ?? props.author;
  return (
    <If when={props.author !== store.data()?.me}>
    <View class="mb-1 flex-row items-center gap-1.5" testID="user-message-author" accessibilityLabel={"Sent by " + name()}>
      <PersonAvatar name={name()} avatar={person()?.avatar} size={20} />
      <UiText size="xs" color="foreground-muted">
        {"Sent by " + name()}
      </UiText>
    </View>
    </If>
  );
}

/** Slot registration (kept here so the runtime only imports this module). */
export function registerUserMessageAuthor(): () => void {
  return UserMessageAuthorSlot.register(TrustmeUserMessageAuthor);
}
