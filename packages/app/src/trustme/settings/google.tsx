// Settings › Providers & Google, Google: the caller's own Google account (its Gmail and Calendar are used by the agents
// that have them switched on) and the agents that use it. Connect opens Google's consent page in the browser; the daemon
// takes Google's answer, and Check again reads the connection back.
import { openUrl, signal, View } from "nsh";
import { type HostStore } from "../../core";
import { Alert, Button, confirmDialog, SettingsCard, SettingsRow, SettingsSection, StatusBadge, toast, UiText } from "../../ui";
import { formatWhen, slugOf } from "./format";
import { trustmeSettings } from "./store";
import type { AgentGoogleUse, GoogleConnectionView } from "@hoorse/protocol/trustme/views";

const SERVICE_NAMES = { gmail: "Gmail", calendar: "Calendar" } as const;

function servicesText(connection: GoogleConnectionView): string {
  const names = connection.services.map((service) => SERVICE_NAMES[service]);
  return names.length > 0 ? names.join(" and ") : "No services";
}

function useText(use: AgentGoogleUse): string {
  return [use.gmail ? "Gmail" : null, use.calendar ? "Calendar" : null].filter(Boolean).join(" · ");
}

export function GoogleSection(props: { host: HostStore }) {
  const store = trustmeSettings(props.host);
  const connection = () => store.google.data()?.connection ?? null;
  const usedBy = () => store.google.data()?.usedBy ?? [];
  const pending = signal<"connect" | "disconnect" | "check" | null>(null);
  // Google's consent page is open in the browser: the person finishes there, then checks again here.
  const waiting = signal(false);
  const error = signal<string | null>(null);

  async function connect() {
    pending.set("connect");
    error.set(null);
    try {
      const url = await store.connectGoogle();
      await openUrl(url).catch(() => {});
      waiting.set(true);
    } catch (err) {
      error.set(err instanceof Error ? err.message : "Could not start the Google sign-in.");
    } finally {
      pending.set(null);
    }
  }

  async function check() {
    pending.set("check");
    error.set(null);
    try {
      await store.google.refresh();
      if (connection()) waiting.set(false);
    } finally {
      pending.set(null);
    }
  }

  async function disconnect() {
    const current = connection();
    if (!current) return;
    const ok = await confirmDialog({
      title: `Disconnect ${current.email}?`,
      message: "Helpers lose Gmail and Calendar until you connect it again.",
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!ok) return;
    pending.set("disconnect");
    error.set(null);
    try {
      await store.disconnectGoogle();
      toast.show(`Disconnected ${current.email}`);
    } catch (err) {
      error.set(err instanceof Error ? err.message : "Could not disconnect.");
    } finally {
      pending.set(null);
    }
  }

  return (
    <View class="gap-6" testID="google-section-root">
      <SettingsSection title="Google" testID="google-section">
        <SettingsCard>
          <If
            when={connection()}
            else={
              <SettingsRow
                label="Not connected"
                hint={waiting() ? "Finish the sign-in in the browser, then check again." : "Lets your helpers use your Gmail and Calendar. Turn each on in a helper's settings."}
                testID="google-none"
              >
                <If
                  when={waiting()}
                  else={
                    <Button variant="default" size="sm" loading={pending() === "connect"} disabled={pending() !== null} testID="google-connect" onPress={() => void connect()}>
                      Connect Google
                    </Button>
                  }
                >
                  <Button variant="outline" size="sm" loading={pending() === "check"} disabled={pending() !== null} testID="google-check" onPress={() => void check()}>
                    Check again
                  </Button>
                </If>
              </SettingsRow>
            }
          >
            {(current) => (
              <SettingsRow
                label={current().email}
                hint={`${servicesText(current())} · since ${formatWhen(current().connectedAt)}`}
                testID="google-connection"
              >
                <View class="flex-row flex-wrap items-center justify-end gap-2">
                  <StatusBadge label={current().status === "needs_reconnect" ? "Needs sign-in" : "Connected"} variant={current().status === "needs_reconnect" ? "error" : "success"} />
                  <If when={current().status === "needs_reconnect"}>
                    <Button variant="default" size="sm" loading={pending() === "connect"} disabled={pending() !== null} testID="google-reconnect" onPress={() => void connect()}>
                      Sign in again
                    </Button>
                  </If>
                  <Button variant="outline" size="sm" disabled={pending() !== null} testID="google-disconnect" onPress={() => void disconnect()}>
                    Disconnect
                  </Button>
                </View>
              </SettingsRow>
            )}
          </If>
        </SettingsCard>
        <If when={connection()?.status === "needs_reconnect"}>
          <Alert
            variant="warning"
            size="sm"
            description="Google stopped trusting this connection (the sign-in expired or was revoked). Helpers can't use Gmail or Calendar until you sign in again."
          />
        </If>
        <If when={error()}>
          <Alert variant="error" size="sm" description={error() ?? ""} testID="google-error" />
        </If>
      </SettingsSection>
      <SettingsSection title="Helpers that use Google" testID="google-agents">
        <SettingsCard>
          <If
            when={usedBy().length > 0}
            else={
              <UiText size="base" color="foreground-muted" testID="google-agents-empty">
                No helper uses Gmail or Calendar yet. Turn them on in a helper's settings.
              </UiText>
            }
          >
            <Each of={usedBy()} key={(use) => use.directory}>
              {(use) => <SettingsRow label={use().name} hint={useText(use())} testID={`google-agent-${slugOf(use().directory)}`} />}
            </Each>
          </If>
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}