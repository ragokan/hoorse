// The fixture app with a probe that counts the touches the shell reports to core's interaction clock
// (`noteInteraction`, which the phone preload waits on), for src/app/interaction.test.tsx. A probe view in
// the sidebar slot stops its touches' propagation, as a control may: the root still hears them first.
import { mount, signal, Text, View } from "nsh";
import { onInteraction } from "../../core";
import { createFixtureCore } from "../../core/fixtures";
import { SidebarSlot } from "../layout/slots";
import { HoorseApp } from "../root";

const count = signal(0);
onInteraction(() => count.set(count() + 1));

function Probe() {
  return (
    <View class="flex-1 gap-2 p-3">
      <Text>{`interactions:${count()}`}</Text>
      <View
        class="h-20 bg-surface1"
        testID="probe-touch-target"
        onTouchStart={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        onTouchEnd={(e) => e.stopPropagation()}
      />
    </View>
  );
}

SidebarSlot.register(Probe);

mount(() => <HoorseApp core={createFixtureCore()} />);
