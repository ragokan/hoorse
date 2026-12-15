import type { HostStore } from "../../core";
import { hostOverview, retainWhileMounted, serviceVersionMessage } from "../../core/ext";
import { SettingsCard, SettingsRow, SettingsSection, UiText } from "../../ui";

export function OpenCodeServiceSection(props: { host: HostStore }) {
  const overview = retainWhileMounted(hostOverview(props.host));
  return (
    <SettingsSection title="OpenCode" testID="opencode-service-section">
      {(() => {
        const current = overview.opencode.state();
        if (current.phase === "loading") return <SettingsRow label="Loading OpenCode status…" />;
        if (current.phase === "disconnected" && !props.host.connected()) return <SettingsRow label="Host is not connected" />;
        if (current.phase === "error") return (
          <SettingsRow
            label="Could not load OpenCode status"
            error={current.error instanceof Error ? current.error.message : "Try reconnecting to the host."}
          />
        );
        const info = current.phase === "ready" ? current.data : null;
        const older = info?.comparison === "older";
        const message = info && serviceVersionMessage(info);
        return (
          <SettingsCard testID="opencode-service-card">
            <SettingsRow label="Service status" hint="External service" error={older ? message : null}>
              <UiText size="base" testID="opencode-service-state">
                {info ? (older ? "Update required" : "Running") : "Unavailable"}
              </UiText>
            </SettingsRow>
            <SettingsRow label="Installed version">
              <UiText size="base">{info?.version ?? "Unavailable"}</UiText>
            </SettingsRow>
            <If when={!older && message}>
              <SettingsRow label={message ?? ""} testID="opencode-version-warning" />
            </If>
          </SettingsCard>
        );
      })()}
    </SettingsSection>
  );
}
