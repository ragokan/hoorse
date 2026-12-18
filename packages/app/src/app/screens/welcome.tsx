// The welcome / empty state (Direct connection, Settings, version). It moves on to New session once a
// host is online.
import { appInfo, effect, openUrl, Scroll, Text, View } from "nsh";
import { trustme } from "#trustme";
import { APP_NAME } from "../../core/native/app-channel";
import { runAction } from "../actions/registry";
import { shellHosts } from "../hosts";
import { landingRoute, navigate, toggleSettings } from "../navigation/router";
import { isNative } from "../platform/form-factor";
import { safeInset } from "../platform/safe-area";
import { Button, cx, Icon, Pressable, textSize, UiText } from "../../ui";
import { weightClass } from "../../ui/design/weights";

function openDirectConnection() {
  if (!runAction("hosts.add.direct", { source: "button" })) navigate({ kind: "settings", page: "hosts" });
}

// A Trustme build opens on its own sign-in, never on this welcome (read once at load: `trustme` is null in Hoorse).
const FIRST_RUN = trustme?.signIn ?? null;

export function WelcomeScreen() {
  if (FIRST_RUN) return <FIRST_RUN />;
  return <HoorseWelcome />;
}

function HoorseWelcome() {
  effect(() => {
    if (shellHosts().anyHostOnline()) navigate(landingRoute(), { replace: true });
  });
  return (
    <View class="flex-1 bg-surface0">
      <Scroll
        class="flex-1"
        contentClass="grow items-center px-6 pt-6"
        contentStyle={{ paddingBottom: safeInset("bottom", 24) }}
        scrollbar={false}
        testID="welcome-screen"
      >
        <View class="w-full grow items-center justify-center">
          <Icon name="hoorse-logo" size={96} color="foreground" />
          <View class="mb-12 items-center gap-2">
            <Text class={cx("text-center text-foreground", weightClass("medium"), textSize.base)}>Welcome to {APP_NAME}</Text>
            <Text class={cx("text-center text-foreground-muted", textSize.base)}>Connect your computer to get started</Text>
            <If when={isNative}>
              <Pressable
                role="link"
                accessibilityLabel="Hoorse on GitHub"
                class="flex-row items-center justify-center gap-1.5"
                onPress={() => void openUrl("https://github.com/ragokan/hoorse")}
              >
                <UiText size="base" weight="medium" color="accent">Hoorse on GitHub</UiText>
                <Icon name="external-link" size={14} color="accent" />
              </Pressable>
            </If>
          </View>
          <View class="w-full max-w-[420px] gap-3">
            <Button variant="tile-primary" leftIcon="link-2" testID="welcome-direct-connection" onPress={openDirectConnection}>
              Direct connection
            </Button>
          </View>
          <Button
            variant="ghost"
            size="sm"
            leftIcon="settings"
            class="mt-6 self-center"
            testID="welcome-open-settings"
            onPress={() => toggleSettings()}
          >
            Settings
          </Button>
        </View>
        <Text class={cx("mt-6 text-center text-foreground-muted", textSize.sm)} testID="welcome-version">{appVersionText()}</Text>
      </Scroll>
    </View>
  );
}
/** `v0.1.0`, `—` without a version. */
export function appVersionText(): string {
  const value = appInfo().version?.trim();
  if (!value) return "\u2014";
  return value.startsWith("v") ? value : `v${value}`;
}
