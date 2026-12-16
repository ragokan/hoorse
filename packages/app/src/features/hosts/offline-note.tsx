// The note a host that cannot be reached gets wherever its last data is shown: "Offline · last updated 18:46".
// Muted, never an error: an offline host comes back by itself (docs/design.md), and what is on screen is what the
// device kept (docs/connected-hosts.md "Offline: the last data"). A host that is only connecting says so after a
// moment, so a healthy launch does not flash it.
import { effect, signal } from "nsh";
import { formatUpdatedAt, type ConnectionStatus, type HostStore } from "../../core";
import { UiText } from "../../ui";

/** How long a host may be connecting before the note shows (a Tailscale dial takes up to about a second). */
export const CONNECTING_NOTE_DELAY_MS = 1500;

/** The note's words, or null for a connected host. `updatedAt` is when the data shown was last known current. */
export function offlineNote(status: ConnectionStatus, updatedAt: number | null, now: number): string | null {
  if (status === "online") return null;
  const state = status === "connecting" || status === "idle" ? "Connecting" : "Offline";
  return updatedAt === null ? state : `${state} · last updated ${formatUpdatedAt(updatedAt, now)}`;
}

/**
 * The host's note (tracked): after a moment while it connects, at once when it is offline. `suffix` adds what that
 * means here, such as why Send is off.
 */
export function HostOfflineNote(props: { host: HostStore; named?: boolean; suffix?: string; class?: string; testID?: string }) {
  const settled = signal(false);
  effect(() => {
    const status = props.host.link.status();
    if (status !== "idle" && status !== "connecting") {
      settled.set(true);
      return;
    }
    settled.set(false);
    const timer = setTimeout(() => settled.set(true), CONNECTING_NOTE_DELAY_MS);
    return () => clearTimeout(timer);
  });
  const text = () => {
    const status = props.host.link.status();
    if ((status === "idle" || status === "connecting") && !settled()) return null;
    const note = offlineNote(status, props.host.updatedAt(), Date.now());
    if (!note) return null;
    return `${props.named ? `${props.host.name()} · ` : ""}${note}${props.suffix ?? ""}`;
  };
  return (
    <If when={text()}>
      {(value) => (
        <UiText size="sm" color="foreground-muted" class={props.class} testID={props.testID ?? "host-offline-note"}>
          {value()}
        </UiText>
      )}
    </If>
  );
}
