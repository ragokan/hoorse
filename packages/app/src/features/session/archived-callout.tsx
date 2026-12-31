// The archived-session callout: it replaces the
// composer of an archived session, so nothing can be sent until Unarchive succeeds. Unarchive restores the
// branch the way History does, archived children too (`HostStore.unarchiveBranch` reads the host's archive
// on press; a failed read restores the session alone).
import { signal, untracked, View } from "nsh";
import { householdChrome } from "../../app";
import { errorMessage, type HostStore } from "../../core";
import { Button, toast, UiText } from "../../ui";

export function ArchivedSessionCallout(props: { host: HostStore; sessionId: string }) {
  const noun = () => (householdChrome().codingTools ? "session" : "chat");
  const unarchiving = signal(false);
  const failure = signal<string | null>(null);
  const unarchive = async () => {
    if (!props.host.connected() || unarchiving()) return;
    failure.set(null);
    unarchiving.set(true);
    let sessionRestored = false;
    try {
      await props.host.unarchiveBranch(props.sessionId, (id) => {
        if (id === props.sessionId) sessionRestored = true;
      });
      await untracked(householdChrome).chatRestored?.(props.host, props.sessionId);
    } catch (error) {
      const message = errorMessage(error) || "Could not unarchive the " + untracked(noun) + ".";
      // A live session drops this callout with its error, so a child that failed is reported the way
      // History reports it.
      if (sessionRestored) toast.error(message);
      else failure.set(message);
    } finally {
      unarchiving.set(false);
    }
  };
  return (
    // `inputAreaContainer`: FOOTER_HEIGHT min, padding 16, the composer's width (`dock-max-width`).
    <View class="relative w-full items-center p-4" style={{ minHeight: 75 }}>
      <View class="w-full max-w-(--dock-max-width) gap-2">
        <View
          class="flex-row items-center justify-center gap-3 rounded-(--radius-container) border border-border-over-page bg-surface1 px-4 py-3 md:px-6 md:py-4"
          testID="agent-archived-callout"
        >
          <UiText size="base" color="foreground-muted">
            {"This " + noun() + " is archived"}
          </UiText>
          <Button
            size="sm"
            variant="secondary"
            loading={unarchiving()}
            disabled={!props.host.connected()}
            testID="agent-unarchive"
            onPress={() => void unarchive()}
          >
            Unarchive
          </Button>
        </View>
        {failure() ? (
          <UiText size="base" color="status-danger-text" class="text-center" testID="agent-unarchive-error">
            {failure()!}
          </UiText>
        ) : null}
      </View>
    </View>
  );
}