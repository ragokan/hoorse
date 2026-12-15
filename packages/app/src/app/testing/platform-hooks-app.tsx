// The fixture app plus probes for the second round of feature hooks: quitting, services, app and
// window activity, shortcuts, adding side panel tabs, session action errors and
// PageLayout's corners. For src/app/platform-hooks.test.tsx.
import { effect, mount, signal, Storage, Text, untracked, View } from "nsh";
import { CoreContext } from "../../core";
import { createFixtureCore } from "../../core/fixtures";
import { appVersion } from "../app-info";
import { shortcutOf } from "../actions/registry";
import { PageLayout, ScreenHeader } from "../headers";
import { registerService } from "../layout/slots";
import { onQuitRequest } from "../lifecycle/quit";
import { registerScreen } from "../navigation/screens";
import { activeSidePanelScope } from "../panels/active";
import { addSidePanelTabs } from "../panels/side-panel-store";
import { registerPanelTabKind } from "../panels/tab-kinds";
import { HoorseApp } from "../root";
import { runSessionAction, sessionActionState, useSessionActionErrors, actionErrorMessage } from "../session-actions";
import { appActive, appActivelyVisible, appLifecycle, appVisible, mainWindowFocused } from "../window/activity";
import { mainWindowOpen } from "../window/AppWindow";

// Quitting: two cleanups, no question (quit.ts has no confirmation).
onQuitRequest(async () => {
  await Storage.setItem("probe:quit-a", "cleaned");
});
onQuitRequest(() => Storage.setItem("probe:quit-b", "cleaned"));

// A service: mounted once, at the root, kept while the main window is closed.
const serviceMounts = signal(0);
const serviceLog = signal<string[]>([]);
registerService(() => {
  serviceMounts.set(untracked(serviceMounts) + 1);
  const core = CoreContext();
  effect(() => {
    const open = mainWindowOpen();
    serviceLog.set([...untracked(serviceLog), `open:${open}`]);
  });
  return <Text testID="service-view">{core ? "service with core" : "service without core"}</Text>;
});

registerPanelTabKind<{ kind: "probe"; name: string }>({
  kind: "probe",
  title: (target) => target.name,
  icon: () => "file",
  persist: false,
  render: (props) => <Text testID="probe-tab-body">{props.target().name}</Text>,
});

// PageLayout's corners: two panes, each with a header inside its page.
registerScreen("machine", () => (
  <View class="flex-1 flex-row">
    <View class="flex-1">
      <PageLayout title="Left">
        <ScreenHeader left={<Text testID="left-header-text">left</Text>} />
      </PageLayout>
    </View>
    <View class="flex-1" testID="right-pane">
      <PageLayout title="Right" corners="top-right">
        <ScreenHeader left={<Text testID="right-header-text">right</Text>} />
      </PageLayout>
    </View>
  </View>
));

const SESSION = { hostId: "local", sessionId: "ses_fx_idle" };
const added = signal("");
const showErrors = signal(false);
let failures = 0;

function ErrorSurface() {
  useSessionActionErrors(SESSION);
  return <Text testID="error-surface">surface</Text>;
}

function button(id: string, label: string, onPress: () => void) {
  return (
    <View testID={id} role="button" onPress={onPress}>
      <Text>{label}</Text>
    </View>
  );
}

function Probes() {
  const state = () => {
    const s = sessionActionState(SESSION);
    return `pending:${s.pending ?? "-"} error:${s.error === undefined ? "-" : actionErrorMessage(s.error)}`;
  };
  return (
    <View class="absolute bottom-2 right-2 gap-1">
      <Text testID="activity">{`life:${appLifecycle()} active:${appActive()} visible:${appVisible()} focused:${mainWindowFocused()} actively:${appActivelyVisible()}`}</Text>
      <Text>{`version:${appVersion()}`}</Text>
      <Text testID="service">{`service-mounts:${serviceMounts()} log:${serviceLog().join(",")}`}</Text>
      <Text>{`settings:${shortcutOf("settings.toggle").join(",")} sidebar:${shortcutOf("sidebar.toggle.left").join(",") || "none"} index:${shortcutOf("session.navigate.index").join(",")}`}</Text>
      <Text>{`added:${added()}`}</Text>
      <Text>{state()}</Text>
      {button("add-tabs", "add tabs", () => {
        const scope = activeSidePanelScope();
        if (!scope) return;
        const targets = [
          { kind: "probe", name: "Probe A" },
          { kind: "probe", name: "Probe B" },
          { kind: "files" },
        ];
        const first = addSidePanelTabs(scope, targets);
        const second = addSidePanelTabs(scope, targets);
        added.set(`${first.length} same:${first.join() === second.join()} last:${first[2]}`);
      })}
      {button("fail-action", "fail action", () => {
        failures += 1;
        const n = failures;
        void runSessionAction(SESSION, "Creating probe", async () => {
          throw new Error(`boom ${n}`);
        });
      })}
      {button("toggle-surface", "toggle surface", () => showErrors.set(!showErrors()))}
      <If when={showErrors()}>
        <ErrorSurface />
      </If>
    </View>
  );
}

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Probes />
  </HoorseApp>
));