// The shell's stand-in screens for routes no feature has registered yet, plus the startup splash
// (screens/startup-splash-screen.tsx). Each keeps the real screen's frame (header row, surface)
// so the layout around it is final; the body says which route it is.
import { Text, View } from "nsh";
import { MenuHeader, PageLayout } from "../headers";
import { setFallbackScreen, type ScreenProps } from "../navigation/screens";
import { routePath } from "../navigation/routes";
import { settingsPage } from "../settings/pages";
import { cx, Icon, textSize } from "../ui";
import { WelcomeScreen } from "./welcome";
import { holdLaunch } from "../platform/launch";

function Body(props: { title: string; detail: string }) {
  return (
    <View class="flex-1 items-center justify-center gap-2 bg-surface0 p-6" testID="placeholder-body">
      <Text class={cx("text-center font-medium text-foreground", textSize.base)}>{props.title}</Text>
      <Text class={cx("text-center text-foreground-muted", textSize.sm)}>{props.detail}</Text>
    </View>
  );
}

/** A screen with a MenuHeader and a body naming the route. */
export function PlaceholderScreen(props: ScreenProps & { title: string }) {
  return (
    <View class="flex-1 bg-surface0" testID={`placeholder-${props.route.kind}`}>
      <MenuHeader title={props.title} />
      <Body title={props.title} detail={routePath(props.route)} />
    </View>
  );
}

function folderName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * The startup splash: the logo centered on `surface0` while the last route is restored. On iOS and
 * Android it holds the launch cover (`useNativeSplashHold(true)`), so the launch screen stays up instead.
 */
export function StartupSplashScreen() {
  holdLaunch();
  return (
    <View testID="startup-splash" desktop={{ windowDrag: true }} class="relative flex-1 items-center justify-center bg-surface0 p-8">
      {/* The source sweeps a shimmer across the logo (1.8 s, linear); not ported (README › Gaps). */}
      <Icon name="hoorse-logo" size={96} color="foreground" />
    </View>
  );
}

function SettingsPlaceholder(props: ScreenProps<"settings">) {
  const page = () => settingsPage(props.route.page, props.route.hostId);
  const render = () => {
    const p = page();
    return p?.render ? p.render({ hostId: props.route.hostId }) : null;
  };
  return (
    <View class="flex-1 bg-surface0" testID={`settings-${props.route.page}`}>
      <If
        when={page()?.render}
        else={
          <PageLayout title={page()?.label ?? props.route.page} testID="placeholder-settings">
            <Text class={cx("ml-1 text-foreground-muted", textSize.sm)}>{routePath(props.route)}</Text>
          </PageLayout>
        }
      >
        {render()}
      </If>
    </View>
  );
}

/** Registers the shell's fallback screen for every route kind. */
export function installFallbackScreens(): void {
  setFallbackScreen("startup", () => <StartupSplashScreen />);
  setFallbackScreen("welcome", () => <WelcomeScreen />);
  setFallbackScreen("session", (p) => <PlaceholderScreen route={p.route} title="Session" />);
  setFallbackScreen("new", (p) => <PlaceholderScreen route={p.route} title="New session" />);
  setFallbackScreen("folder", (p) => <PlaceholderScreen route={p.route} title={folderName(p.route.folder)} />);
  setFallbackScreen("host-automations", (p) => <PlaceholderScreen route={p.route} title="Automations" />);
  setFallbackScreen("history", (p) => <PlaceholderScreen route={p.route} title="History" />);
  setFallbackScreen("automations", (p) => <PlaceholderScreen route={p.route} title="Automations" />);
  setFallbackScreen("machine", (p) => <PlaceholderScreen route={p.route} title="Machine" />);
  setFallbackScreen("open-project", (p) => <PlaceholderScreen route={p.route} title="Open project" />);
  setFallbackScreen("settings", (p) => <SettingsPlaceholder route={p.route} />);
}

