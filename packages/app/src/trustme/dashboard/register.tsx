// Registers the Dashboard route's screen without loading the screen itself: the screen is imported the first time
// the Dashboard shows (nothing of it is bundled into the startup module graph).
import { signal, untracked, View } from "nsh";
import { registerScreen, type ScreenComponent, type ScreenProps } from "../../app";
import { Spinner, UiText } from "../../ui";

const loaded = signal<ScreenComponent<"dashboard"> | null>(null);
const failed = signal(false);
let pending: Promise<void> | null = null;

function load(): void {
  if (loaded() || pending) return;
  pending = import("./screen")
    .then((module) => {
      loaded.set(module.DashboardScreen);
    })
    .catch((error) => {
      console.warn("Trustme's Dashboard could not load", error);
      failed.set(true);
    });
}

function LazyDashboard(props: ScreenProps<"dashboard">) {
  load();
  return (
    <If
      when={loaded()}
      else={
        <View class="min-h-0 flex-1 items-center justify-center gap-2" testID="trustme-dashboard-loading">
          <If when={failed()} else={<Spinner size={24} />}>
            <UiText size="sm" color="foreground-muted">
              The Dashboard could not be loaded.
            </UiText>
          </If>
        </View>
      }
    >
      {(component) => untracked(() => component()(props))}
    </If>
  );
}

export function registerDashboardScreen(): () => void {
  return registerScreen("dashboard", LazyDashboard);
}
