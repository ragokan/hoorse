// Settings › Saved hosts › Local daemon. The switch is `daemon.runWhileOpen` in main's desktop settings;
// the status is main's (local-daemon-status.ts); where the daemon listens is asked of the daemon itself
// over the app's connection to it, every 5 s while the app is visible.
import { signal, Text, View } from "nsh";
import { pollWhileAppDataActive } from "../../../app";
import { APP_NAME } from "../../../core/native/app-channel";
import { CoreContext } from "../../../core";
import { extDaemon } from "../../../core/ext";
import { Alert, bookText, Button, codeFontStyle, cx, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, textSize, toast, UiText, weightClass } from "../../../ui";
import { DESKTOP_PROFILE } from "./desktop-profile";
import { useDesktopSettings } from "./desktop-settings-ui";
import { describeReachability, type ReachabilityRow } from "./local-daemon-reachability";
import {
  isStrayDaemon,
  setLocalDaemonStatusData,
  startLocalDaemon,
  useLocalDaemonStatus,
  type LocalDaemonStatus,
} from "./local-daemon-status";

// Matches the agent `hoorse daemon service` prints; disable first, so the agent stays off after
// the next login, then stop it.
export const LAUNCHD_COMMANDS = [
  `launchctl disable gui/$(id -u)/${DESKTOP_PROFILE.daemon.launchdLabel}`,
  `launchctl bootout gui/$(id -u)/${DESKTOP_PROFILE.daemon.launchdLabel}`,
];

// Interfaces change while Settings is open: Tailscale comes up.
const REACHABILITY_REFRESH_MS = 5_000;

const STARTED_BY_LABEL = {
  app: `started by ${APP_NAME}`,
  service: "started by the system service",
  other: `started outside ${APP_NAME}`,
} as const;

/** `withAddresses` drops the listen address when the rows below list where the daemon listens. */
export function describeStatus(status: LocalDaemonStatus | null, withAddresses: boolean): string {
  if (!status) return "Checking...";
  switch (status.state) {
    case "stopped":
    case "failed":
      return "Not running";
    case "starting":
      return status.startedBy === "app"
        ? "Starting..."
        : `Starting, ${STARTED_BY_LABEL[status.startedBy]}`;
    case "running": {
      const where = withAddresses ? "Running" : `Running on ${status.listen}`;
      return `${where}, ${STARTED_BY_LABEL[status.startedBy]}`;
    }
  }
}

/**
 * Asks the daemon itself over the app's connection to it; the PID lock holds only the endpoint.
 * Null until a running daemon answers.
 */
function useLocalDaemonReachability(serverId: () => string | null): () => ReachabilityRow[] | null {
  const core = CoreContext();
  const rows = signal<{ id: string; rows: ReachabilityRow[] | null } | null>(null);
  const host = () => {
    const id = serverId() ?? "";
    return id === "" ? undefined : core?.hosts().find((entry) => entry.serverId() === id);
  };
  const isConnected = () => {
    const current = host();
    return current !== undefined && extDaemon(current).connected();
  };
  pollWhileAppDataActive(
    async () => {
      const current = host();
      const id = serverId();
      if (!current || !id) return;
      const next = describeReachability(await extDaemon(current).getDaemonStatus());
      rows.set({ id, rows: next });
    },
    REACHABILITY_REFRESH_MS,
    { when: () => (serverId() ?? "") !== "" && isConnected() },
  );
  return () => {
    const data = rows();
    return data && data.id === serverId() ? data.rows : null;
  };
}

/** The beta has no launchd agent to turn off; main names its own stop command instead. */
function ExternalDaemonNotice(props: { status: LocalDaemonStatus | null }) {
  const stopCommands = () => {
    const status = props.status;
    return status?.state === "running" || status?.state === "starting" ? status.stopCommands : undefined;
  };
  const commands = () => stopCommands() ?? LAUNCHD_COMMANDS;
  return (
    <Alert
      size="sm"
      variant="info"
      title="A daemon is already running"
      testID="desktop-local-daemon-external"
      description={
        <View class="gap-2">
          <UiText size="sm" color="foreground-muted">
            {stopCommands()
              ? `It was started outside the app, so ${APP_NAME} uses it and never stops it. To run the daemon only while ${APP_NAME} is open, stop it in Terminal, then quit and reopen ${APP_NAME}:`
              : `It was started outside the app, so ${APP_NAME} uses it and never stops it. To run the daemon only while ${APP_NAME} is open, turn off its launchd agent in Terminal, which stops its agents, then quit and reopen ${APP_NAME}:`}
          </UiText>
          <Each of={commands()}>
            {(command) => (
              <Text style={{ ...codeFontStyle(), userSelect: "text" }} class={cx("font-mono text-foreground", textSize.sm)}>
                {command()}
              </Text>
            )}
          </Each>
        </View>
      }
    />
  );
}

/** Desktop only: start the local daemon with the app and stop it on quit. */
export function LocalDaemonSection() {
  const { settings, isSaving, updateSettings } = useDesktopSettings();
  const status = useLocalDaemonStatus();
  const isStarting = signal(false);
  const enabled = () => settings().daemon.runWhileOpen;
  const canStart = () => status()?.state === "stopped" || status()?.state === "failed";
  const running = () => status()?.state === "running";
  const reachability = useLocalDaemonReachability(() => {
    const current = status();
    return current?.state === "running" ? current.serverId : null;
  });
  // A daemon started another way (launchd, the CLI) is shown with the setting off too.
  const showStatus = () => enabled() || running() || status()?.state === "starting";

  const handleEnabledChange = (runWhileOpen: boolean) => {
    void updateSettings({ daemon: { runWhileOpen } }).catch(() => {
      // useDesktopSettings owns the user-visible error.
    });
  };

  const handleStart = () => {
    isStarting.set(true);
    void startLocalDaemon()
      .then((next) => {
        if (next) setLocalDaemonStatusData(next);
        return undefined;
      })
      .catch((error) => {
        // Reported via reportDesktopIpcError.
        console.error("[LocalDaemon] Failed to start", error);
        toast.error("Unable to start the daemon.");
      })
      .finally(() => isStarting.set(false));
  };

  return (
    <SettingsSection title="Local daemon" testID="desktop-local-daemon">
      <SettingsCard>
        <SettingsSwitch
          testID="desktop-local-daemon-switch"
          label={`Run the local daemon while ${APP_NAME} is open`}
          hint={`${APP_NAME} starts the daemon when it opens and stops it when you quit. A daemon started another way keeps running.`}
          value={enabled()}
          disabled={isSaving()}
          onChange={handleEnabledChange}
        />
        <If when={showStatus()}>
          <SettingsRow testID="desktop-local-daemon-status" label="Status" hint={describeStatus(status(), reachability() !== null)}>
            <If when={enabled() && canStart()}>
              <Button variant="outline" size="sm" disabled={isStarting()} testID="desktop-local-daemon-start" onPress={handleStart}>
                {isStarting() ? "Starting..." : "Start"}
              </Button>
            </If>
          </SettingsRow>
        </If>
        <Each of={reachability() ?? []} key={(row) => row.id}>
          {(row) => (
            <SettingsRow
              testID={`desktop-local-daemon-reachable-${row().id}`}
              label={row().label}
              hint={
                <Text style={{ userSelect: "text" }} class={cx("mt-1 text-foreground-muted", textSize.sm, bookText() && weightClass("book"))}>
                  {row().value}
                </Text>
              }
            />
          )}
        </Each>
      </SettingsCard>
      <If when={enabled() && isStrayDaemon(status())}>
        <ExternalDaemonNotice status={status()} />
      </If>
      <If when={enabled() && status()?.state === "failed"}>
        <Alert
          size="sm"
          variant="error"
          title="Unable to start the daemon"
          description={(status() as { message?: string } | null)?.message ?? ""}
          testID="desktop-local-daemon-error"
        />
      </If>
    </SettingsSection>
  );
}
