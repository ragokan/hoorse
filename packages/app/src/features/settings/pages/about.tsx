// Settings › About (screens/settings/about-page.tsx): this device's version, then each saved host's, so a
// mismatch shows in one place. Opening it asks asleep hosts again (retryOfflineHosts("hosts_view")).
import { type JSX, untracked, View } from "nsh";
import { appVersionText } from "../../../app";
import { CoreContext, type HostStore } from "../../../core";
import { SettingsCard, SettingsRow, SettingsSection, UiText } from "../../../ui";
import { retryOfflineHosts } from "../../hosts/host-picker";
import { hostLabel, hostVersionStatus, sortedHosts, VERSION_MISMATCH } from "../../hosts/model";

function AboutHostRow(props: { host: HostStore }) {
  const status = () => hostVersionStatus(props.host);
  return (
    <SettingsRow
      label={hostLabel(props.host)}
      hint={status().isMismatch ? VERSION_MISMATCH : undefined}
      testID={`settings-about-host-${props.host.id}`}
    >
      <UiText
        size="base"
        color={status().passwordRequired ? "destructive-text" : status().isMismatch ? "palette-amber-500" : "foreground-muted"}
        numberOfLines={1}
        testID={`settings-about-host-status-${props.host.id}`}
      >
        {status().text}
      </UiText>
    </SettingsRow>
  );
}

export function AboutPage(): JSX.Element {
  const core = CoreContext();
  const hosts = () => sortedHosts(core);
  // An asleep host has no version to show until it answers, so ask it again on open.
  retryOfflineHosts(untracked(hosts));
  return (
    <View testID="settings-about-page">
      <SettingsSection title="About" testID="settings-about">
        <SettingsCard>
          <SettingsRow label="App version" hint="This device">
            <UiText size="base" color="foreground-muted" testID="settings-about-app-version">
              {appVersionText()}
            </UiText>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <If when={hosts().length > 0}>
        <SettingsSection title="Connected hosts" testID="settings-about-hosts">
          <SettingsCard>
            <Each of={hosts()} key={(host) => host.id}>
              {(host) => <AboutHostRow host={host()} />}
            </Each>
          </SettingsCard>
        </SettingsSection>
      </If>
    </View>
  );
}
