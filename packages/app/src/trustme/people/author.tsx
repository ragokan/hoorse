// "Sent by <name>" above a user message, from its `metadata.trustme.author` annotation (INTERFACES.md §4).
import { cleanup, computed, View } from "nsh";
import { UserMessageAuthorSlot } from "../../app";
import { useOptionalTimeline } from "../../features/timeline/view-state";
import { useCore, type HostStore } from "../../core";
import { UiText } from "../../ui";
import { PersonAvatar } from "./avatar";
import { trustmeHost } from "./host";
import { personById, trustmePeople } from "./store";

/** The person id a user message's annotation names, or null (an automation turn has none). */
function messageAuthor(metadata: Record<string, unknown> | undefined): string | null {
  const annotation = metadata?.trustme;
  if (!annotation || typeof annotation !== "object") return null;
  const author = (annotation as { author?: unknown }).author;
  return typeof author === "string" && author.length > 0 ? author : null;
}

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
    <View class="mb-1 flex-row items-center gap-1.5" testID="user-message-author" accessibilityLabel={"Sent by " + name()}>
      <PersonAvatar name={name()} avatar={person()?.avatar} size={20} />
      <UiText size="xs" color="foreground-muted">
        {"Sent by " + name()}
      </UiText>
    </View>
  );
}

/** Slot registration (kept here so the runtime only imports this module). */
export function registerUserMessageAuthor(): () => void {
  return UserMessageAuthorSlot.register(TrustmeUserMessageAuthor);
}
