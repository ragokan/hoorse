// The fixture app with a probe sidebar for src/app/mobile.test.tsx and src/app/back.test.tsx: rows that open routes (a
// session holding the drawer until a probe says its chat shows, another session, Settings), a Back listener a test adds
// and removes, and a row that shows a toast. Over the shell, as text, what a test reads: the panel the compact drawer
// rests on, the insets, `leaves:N` (the moves leaveApp made: a stand-in for the native task, configureLeaveApp) and
// `presses:N` (the Back listener's presses). Outside the drawer, because selectors skip what a transform moves off screen.
import { mount, safeArea, safeAreaInsets, signal, Text, View } from "nsh";
import { BackHandler } from "nsh/mobile";
import { createFixtureCore } from "../../core/fixtures";
import { holdMobileDrawerUntilShown, releaseMobileDrawerHold, settledMobilePanel } from "../layout/mobile-panels";
import { SidebarSlot } from "../layout/slots";
import { navigate } from "../navigation/router";
import { configureLeaveApp } from "../platform/leave-app";
import { HoorseApp } from "../root";
import { readJson } from "../storage";
import { Pressable, toast } from "../../ui";

const HELD = { hostId: "local", sessionId: "ses_fx_running" };
const OTHER = { hostId: "local", sessionId: "ses_fx_done" };

// A test says the home app started the app with the stored flag, as Android's `startedFromHome` would: the app then registers no
// Back listener at the root of Back and the system leaves (`leaves:N` stays 0, `app.back()` finds nothing to go back from).
const STARTED_FROM_HOME_KEY = "@test:started-from-home";
const leaves = signal(0);
configureLeaveApp({
  async moveTaskToBack() {
    leaves.set(leaves() + 1);
    return true;
  },
  async startedFromHome() {
    return (await readJson(STARTED_FROM_HOME_KEY)) === true;
  },
});

const presses = signal(0);
let offProbeListener: (() => void) | null = null;
function addProbeListener(): void {
  if (offProbeListener) return;
  offProbeListener = BackHandler.on("press", () => {
    presses.set(presses() + 1);
    return true;
  });
}
function removeProbeListener(): void {
  offProbeListener?.();
  offProbeListener = null;
}

function Readouts() {
  const insets = safeAreaInsets();
  return (
    <View class="absolute left-0 top-0" style={{ pointerEvents: "none" }}>
      <Text>{`drawer:${settledMobilePanel()}`}</Text>
      <Text>{`insets:${safeArea().top}/${insets().top}/${safeArea().bottom}`}</Text>
      <Text>{`leaves:${leaves()}`}</Text>
      <Text>{`presses:${presses()}`}</Text>
    </View>
  );
}

function Probe() {
  return (
  <View class="flex-1 gap-2 p-3" testID="probe-sidebar">
    <Pressable
      accessibilityLabel="Open settings"
      testID="probe-open-settings"
      onPress={() => navigate({ kind: "settings", page: "hosts" })}
    >
      <Text>Settings</Text>
    </Pressable>
    <Pressable
      accessibilityLabel="Open a held session"
      testID="probe-open-held"
      onPress={() => {
        holdMobileDrawerUntilShown(HELD);
        navigate({ kind: "session", ...HELD });
      }}
    >
      <Text>Held session</Text>
    </Pressable>
    <Pressable accessibilityLabel="Another chat shows" testID="probe-other-shown" onPress={() => releaseMobileDrawerHold({ hostId: "local", sessionId: "ses_other" })}>
      <Text>Other chat shows</Text>
    </Pressable>
    <Pressable accessibilityLabel="The chat shows" testID="probe-held-shown" onPress={() => releaseMobileDrawerHold(HELD)}>
      <Text>Chat shows</Text>
    </Pressable>
    <Pressable accessibilityLabel="Open another session" testID="probe-open-other" onPress={() => navigate({ kind: "session", ...OTHER })}>
      <Text>Another session</Text>
    </Pressable>
    <Pressable
      testID="probe-replace-startup"
      onPress={() => navigate({ kind: "new", hostId: "local" }, { replace: true, startupReplacement: true })}
    >
      <Text>Replace restored session</Text>
    </Pressable>
    <Pressable accessibilityLabel="Add a Back listener" testID="probe-add-listener" onPress={addProbeListener}>
      <Text>Add a Back listener</Text>
    </Pressable>
    <Pressable accessibilityLabel="Remove the Back listener" testID="probe-remove-listener" onPress={removeProbeListener}>
      <Text>Remove the Back listener</Text>
    </Pressable>
    <Pressable accessibilityLabel="Show a toast" testID="probe-toast" onPress={() => toast.show("Probe toast")}>
      <Text>Show a toast</Text>
    </Pressable>
  </View>
  );
}
SidebarSlot.register(() => <Probe />);

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Readouts />
  </HoorseApp>
));
