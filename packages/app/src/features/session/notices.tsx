// The notices above the composer. `SessionReadFeedback` sits between them (SessionScreen's read failure).
import { cleanup, effect, untracked, View } from "nsh";
import { appDataActive, runSessionAction, sessionActionState } from "../../app";
import { errorMessage, formatTimeOfDay, type HostStore, type SessionInfo, type SessionStatus, sessionIsRunning } from "../../core";
import { hostOverview } from "../../core/ext/host-overview";
import { settingsWritesAllowed } from "../../core/ext/settings/version";
import { Alert, Button, toast, UiText } from "../../ui";

/** `SessionServiceNotice`: the OpenCode service's state where it keeps the session from working. */
export function SessionServiceNotice(props: { host: HostStore }) {
  const overview = hostOverview(props.host);
  cleanup(overview.retain());
  const service = overview.opencode.state;
  const banner = () => settingsWritesAllowed(service(), props.host.versionMismatch()).banner;
  const failure = () => {
    const value = service();
    if (value.phase === "error") return errorMessage(value.error);
    if (value.phase === "ready" && value.data === null || value.phase === "disconnected" && props.host.connected())
      return "OpenCode service: unavailable.";
    return null;
  };
  return (
    <>
      <If when={banner()}>{(text) => <Alert variant="warning" description={text()} testID="session-service-version" />}</If>
      <If when={service().phase === "loading"}>
        <UiText size="sm" color="foreground-muted" testID="session-service-checking">
          Checking OpenCode service…
        </UiText>
      </If>
      <If when={service().phase === "disconnected" && !props.host.connected()}>
        <UiText size="sm" color="foreground-muted" testID="session-service-disconnected">
          Host disconnected.
        </UiText>
      </If>
      <If when={failure()}>
        {(text) => (
          <View class="items-start gap-1" testID="session-service-failure">
            <Alert variant="error" description={text()} />
            <Button variant="ghost" onPress={() => overview.opencode.refresh()}>
              Retry service status
            </Button>
          </View>
        )}
      </If>
    </>
  );
}

const CANCELED = "Automatic resume canceled. An already-starting turn may still arrive.";
const CANCELING = "Canceling automatic resume";

/**
 * `usePoolResumeControls` + `PoolResumeNotice`: an automatic Claude resume scheduled for this session. Core reads
 * the resumes while the notice shows (again on the session's execution and inbox events); the app's return to
 * the screen reads them again (`subscribeToAppResume` → `refreshPoolResumes`). Cancel runs as the session's action.
 */
export function PoolResumeNotice(props: {
  host: HostStore;
  hostId: string;
  sessionID: string;
  status: () => SessionStatus | undefined;
  writable: () => boolean;
}) {
  const read = props.host.poolResume(props.sessionID);
  cleanup(read.retain());
  let visible = untracked(appDataActive);
  effect(() => {
    const now = appDataActive();
    if (now && !visible) untracked(() => props.host.refreshPoolResumes());
    visible = now;
  });
  const ref = { hostId: props.hostId, sessionId: props.sessionID };
  const pending = () => sessionActionState(ref).pending;
  const resumeAt = () => {
    if (sessionIsRunning(props.status())) return null;
    let at: number | null = null;
    for (const row of read.rows()) if (row.nextDueAt !== null && (at === null || row.nextDueAt < at)) at = row.nextDueAt;
    return at;
  };
  const cancel = async () => {
    if (!props.writable() || pending()) return;
    const result = await runSessionAction(ref, CANCELING, () => props.host.cancelPoolResume(props.sessionID));
    if (result.ok) toast.show(CANCELED);
  };
  return (
    <If when={resumeAt()}>
      {(at) => (
        <Alert testID="pool-resume-notice" variant="warning" description={`Usage limited · resumes automatically at ${formatTimeOfDay(at())}`}>
          <Button
            testID="cancel-pool-resume"
            accessibilityLabel="Cancel automatic resume"
            size="sm"
            variant="ghost"
            disabled={!props.writable() || !!pending()}
            loading={pending() === CANCELING}
            onPress={() => void cancel()}
          >
            Cancel automatic resume
          </Button>
        </Alert>
      )}
    </If>
  );
}

/** `MissingFolderNotice`: the session's folder is gone from the host. */
export function MissingFolderNotice(props: { host: HostStore; directory: () => string | undefined }) {
  const missing = () => {
    const directory = props.directory();
    return directory ? props.host.folderIdentity(directory) === null : false;
  };
  return (
    <If when={missing()}>
      <UiText size="sm" color="foreground-muted" testID="missing-folder-notice">
        This folder no longer exists.
      </UiText>
    </If>
  );
}

/** `SessionRevertNotice`: a staged revert waits for a rewind; hidden while the session's "Rewinding" runs. */
export function SessionRevertNotice(props: { hostId: string; sessionId: string; info: () => SessionInfo | undefined }) {
  const rewinding = () => sessionActionState({ hostId: props.hostId, sessionId: props.sessionId }).pending === "Rewinding";
  return (
    <If when={props.info()?.revert && !rewinding()}>
      <Alert variant="warning" description="This session has a staged revert. Rewind to a message to finish it." testID="session-revert-notice" />
    </If>
  );
}
