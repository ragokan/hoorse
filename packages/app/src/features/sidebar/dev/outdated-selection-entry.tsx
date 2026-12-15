// Harness for the daemon-outdated callout's last-session selection: the source over a Core whose remote
// host is outdated and the local daemon is current, on the History route, mountable and unmountable on
// demand, with the active callout named. For outdated-selection.test.tsx alongside this file.
import { mount, signal, Text, View } from "nsh";
import { activeSidebarCallout, resetNavigation } from "../../../app";
import { Button } from "../../../ui";
import { DaemonOutdatedCalloutSource } from "../daemon-outdated-callout-source";
import { outdatedRemoteCore } from "./outdated-remote";

const core = outdatedRemoteCore("live");
const shown = signal(true);

resetNavigation({ kind: "history" });

function Root() {
  return (
    <View class="flex-1 gap-2 p-4">
      <Text testID="outdated-selection-active">{`active:${activeSidebarCallout()?.testID ?? "none"}`}</Text>
      <Button testID="outdated-selection-hide" onPress={() => shown.set(false)}>
        Hide source
      </Button>
      <Button testID="outdated-selection-show" onPress={() => shown.set(true)}>
        Show source
      </Button>
      <If when={shown()}>
        <DaemonOutdatedCalloutSource core={core} />
      </If>
    </View>
  );
}

mount(() => <Root />);
