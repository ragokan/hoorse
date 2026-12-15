import { computed, effect, type JSX, signal, View } from "nsh";
import { landingRoute, manageHost, navigate, retryHost, toggleSettings, WorkspaceUnreachable } from "../../app";
import type { ConnectionStatus } from "../../core";
import {
  QUIET_TOAST_CEILING_MS,
  TIMELINE_SYNC_LABELS,
  type TimelineSyncState,
  UPDATING_TOAST_DELAY_MS,
} from "../../core/model/sync-status";
import { Button, Spinner, UiText } from "../../ui";

function openNewSession() {
  navigate(landingRoute());
}

/** `errorContainer` + `errorText` / `statusText` / `errorAction`. */
function CenterState(props: { testID?: string; children?: JSX.Element }) {
  return (
    <View class="flex-1 bg-surface0" testID={props.testID}>
      <View class="flex-1 items-center justify-center gap-3 px-6">{props.children}</View>
    </View>
  );
}

/** `inline`: in the requests column above the composer (`SessionReadFeedback`), sized to its text. */
export function AgentLoadErrorView(props: { message: string; onRetry: () => void; inline?: boolean }) {
  return (
    <View class={props.inline ? "bg-surface0" : "flex-1 bg-surface0"} testID="agent-load-error">
      <View class={props.inline ? "items-center justify-center" : "flex-1 items-center justify-center"}>
        <UiText size="base" color="foreground-muted" class="text-center">
          Failed to load session
        </UiText>
        <UiText size="base" color="foreground-muted" class="mt-2 text-center" selectable>
          {props.message}
        </UiText>
        <View class="mt-4 flex-row flex-wrap justify-center gap-2">
          <Button size="sm" variant="secondary" testID="agent-load-error-retry" onPress={props.onRetry}>
            Retry
          </Button>
          <Button size="sm" variant="secondary" onPress={openNewSession}>
            New session
          </Button>
        </View>
      </View>
    </View>
  );
}

/** A session the host no longer has. */
export function AgentMissingState() {
  return (
    <View class="flex-1 bg-surface0" testID="agent-not-found">
      <View class="flex-1 items-center justify-center">
        <UiText size="base" color="foreground-muted" class="text-center">
          Session not found
        </UiText>
        <View class="mt-4 flex-row flex-wrap justify-center gap-2">
          <Button size="sm" variant="secondary" testID="agent-not-found-new-session" onPress={openNewSession}>
            New session
          </Button>
        </View>
      </View>
    </View>
  );
}

/** A route naming a host this device doesn't have. */
export function UnknownHostState(props: { label: string }) {
  return (
    <CenterState>
      <UiText size="base" color="foreground-muted" class="text-center">
        {`Cannot open this session because ${props.label} is not configured on this device.`}
      </UiText>
      <UiText size="base" color="foreground-muted" class="mt-2 text-center">
        Add the host in Settings or open a session on a configured server to continue.
      </UiText>
      <View class="mt-4 flex-row flex-wrap justify-center gap-2">
        <Button size="sm" variant="secondary" onPress={() => toggleSettings()}>
          Open Settings
        </Button>
        <Button size="sm" variant="secondary" onPress={openNewSession}>
          New session
        </Button>
      </View>
    </CenterState>
  );
}

/**
 * `SessionUnavailable`: a session the host could not be asked about yet. An offline or failed host
 * shows `WorkspaceUnreachable` (Retry, Manage host); otherwise `AgentSessionUnavailableState`: a
 * spinner while online (the read is on its way), else the connection's state.
 */
export function SessionUnavailableState(props: { hostId: string; label: string; status: ConnectionStatus; lastError: string | null }) {
  return (
    <If
      when={props.status !== "offline" && props.status !== "error"}
      else={
        <WorkspaceUnreachable
          hostName={props.label}
          connectionStatus={props.status}
          lastError={props.lastError}
          onRetry={() => retryHost(props.hostId)}
          onManageHost={() => manageHost(props.hostId)}
        />
      }
    >
      <AgentSessionUnavailableState label={props.label} status={props.status} lastError={props.lastError} />
    </If>
  );
}

/** `AgentSessionUnavailableState`: a spinner while online, else connecting or reconnecting to the host. */
function AgentSessionUnavailableState(props: { label: string; status: ConnectionStatus; lastError: string | null }) {
  return (
    <If
      when={props.status !== "online"}
      else={
        <View class="flex-1 bg-surface0" testID="agent-loading">
          <View class="flex-1 items-center justify-center">
            <Spinner size="large" color="foreground-muted" />
          </View>
        </View>
      }
    >
      <CenterState testID="agent-unavailable">
        <If
          when={props.status === "connecting" || props.status === "idle"}
          else={
            <>
              <UiText size="base" weight="semibold" class="text-center">
                {`Reconnecting to ${props.label}...`}
              </UiText>
              <UiText size="base" color="foreground-muted" class="text-center">
                We will show this session again as soon as the host is reachable.
              </UiText>
              {props.lastError ? (
                <UiText size="sm" color="foreground-muted" class="text-center" selectable>
                  {props.lastError}
                </UiText>
              ) : null}
            </>
          }
        >
          <Spinner size="large" color="foreground-muted" />
          <UiText size="base" color="foreground-muted" class="text-center">
            {`Connecting to ${props.label}...`}
          </UiText>
          <UiText size="base" color="foreground-muted" class="mt-2 text-center">
            We will show this session once the host is online.
          </UiText>
        </If>
      </CenterState>
    </If>
  );
}

/** `HistorySyncOverlay`: the stream's first read, over the empty stream. */
export function HistorySyncOverlay() {
  return (
    <View class="absolute inset-0 z-40 items-center justify-center bg-surface0" testID="agent-history-overlay">
      <Spinner size="large" color="foreground-muted" />
    </View>
  );
}

type SyncToast = "loading" | "reconnecting" | "updating";

/** sync-status.tsx `toastState`: the toast a sync state earns (`catching_up` reads "Updating messages"). */
function syncToast(sync: TimelineSyncState): { state: SyncToast | null; quiet: boolean } {
  if (!sync) return { state: null, quiet: false };
  const quiet = "quiet" in sync && sync.quiet === true;
  if (sync.status === "catching_up") return { state: sync.ui === "status" ? "updating" : null, quiet };
  return { state: sync.status, quiet };
}

/**
 * use-shown-after-delay.ts: true once `active` has stayed true for `delayMs`. A shorter spell never shows,
 * so work that finishes inside the delay leaves no flash; turning `active` off hides it at once.
 */
function shownAfterDelay(active: () => boolean, delayMs: () => number): () => boolean {
  const elapsed = signal(false);
  effect(() => {
    if (!active()) {
      elapsed.set(false);
      return;
    }
    const timer = setTimeout(() => elapsed.set(true), delayMs());
    return () => clearTimeout(timer);
  });
  return () => active() && elapsed();
}

/**
 * `TimelineSyncStatus` (timeline/sync-status.tsx): the chat's sync state (`SessionTimeline.syncState`) as the
 * panel's toast. "Loading conversation" (a chat that hasn't shown its history being read) and "Reconnecting" show
 * at once; "Updating messages" after `UPDATING_TOAST_DELAY_MS`, so a check that finds nothing never flashes; a
 * `quiet` state only once it outlasts `QUIET_TOAST_CEILING_MS`. It stays until the sync ends (no dismiss).
 * The toast is `ToastViewport` placement "panel": 12 below the chat's top, 16 from the sides, centered, 92 % wide
 * up to 480; the card `surface0`, radius 16, border, padding 12×8, gap 8, shadow md, an 18 pt spinner in
 * `foreground`. Under a floating compact header it keeps below the header (`useFloatingHeaderOverlayClearance`).
 */
export function TimelineSyncStatus(props: { sync: TimelineSyncState; /** The floating header's height. */ topInset?: number }) {
  const current = computed(() => syncToast(props.sync).state);
  const quiet = computed(() => syncToast(props.sync).quiet);
  const delayed = computed(() => current() === "updating" || (current() === "reconnecting" && quiet()));
  const shown = shownAfterDelay(delayed, () => (quiet() ? QUIET_TOAST_CEILING_MS : UPDATING_TOAST_DELAY_MS));
  const state = computed(() => (delayed() && !shown() ? null : current()));
  return (
    <If when={state()}>
      {(kind) => (
        <View class="absolute left-4 right-4 z-50 items-center" style={{ top: 12 + (props.topInset ?? 0), pointerEvents: "box-none" }}>
          <View class="w-[92%] max-w-[480px] items-center" style={{ pointerEvents: "box-none" }}>
            <View
              role="alert"
              class="max-w-full flex-row items-center gap-2 self-center rounded-2xl border border-border bg-surface0 px-3 py-2 shadow-md"
              testID={`agent-${kind()}-toast`}
            >
              <View class="items-center justify-center">
                <Spinner size={18} color="foreground" />
              </View>
              <UiText size="base" testID="app-toast-message">
                {TIMELINE_SYNC_LABELS[kind()]}
              </UiText>
            </View>
          </View>
        </View>
      )}
    </If>
  );
}

/**
 * `sessionReadFailureMessage` for the one read Core has (the timeline's page read): a session the host
 * answered it doesn't have (`SessionTimeline.notFound()`) was deleted.
 */
export function sessionReadFailureMessage(error: string | null, notFound: boolean): string | null {
  if (!error) return null;
  return notFound ? "This session was deleted." : error;
}