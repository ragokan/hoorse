// The main pane of an archived session whose project is not known yet (default app:
// packages/app/src/navigation/archive-exit-pending.tsx). Its own worktree may be gone, so this shows
// neither it nor the transcript. The header keeps the sidebar toggle, so navigation works while
// the project loads or its read fails. It never navigates: the archive exit does that once the
// destination folder is known.
import { View } from "nsh";
import { MenuHeader } from "../../app";
import type { HostStore } from "../../core";
import { errorMessage } from "../../core";
import { Spinner, UiText } from "../../ui";
import { AgentLoadErrorView, SessionUnavailableState } from "./states";

export function ArchiveExitPending(props: {
  host: HostStore;
  loading: () => boolean;
  error: () => unknown;
  onRetry: () => void;
}) {
  const host = props.host;
  return (
    <View class="flex-1 bg-surface0" testID="archive-exit-pending">
      <MenuHeader title="New session" />
      <If when={host.connected()}>
        <If
          when={() => {
            const error = props.error();
            return error !== null && error !== undefined && !props.loading() ? error : null;
          }}
        >
          {(error) => <AgentLoadErrorView message={errorMessage(error())} onRetry={props.onRetry} />}
        </If>
        <If when={() => props.loading() || !(props.error() != null)}>
          <View class="flex-1 items-center justify-center gap-3 px-6" testID="archive-exit-pending-loading">
            <Spinner size="small" color="foreground-muted" />
            <UiText size="base" color="foreground-muted" class="text-center">
              Loading this session’s project…
            </UiText>
          </View>
        </If>
      </If>
      <If when={!host.connected()}>
        <SessionUnavailableState hostId={host.id} label={host.name()} status={host.link.status()} lastError={host.error()} />
      </If>
    </View>
  );
}
