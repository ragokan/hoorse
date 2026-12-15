// The fixture app with BackHeader as the History screen (no screen uses it yet), and a count of its
// back presses. For src/app/button-variants.test.tsx.
import { mount, signal, Text, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { BackHeader } from "../headers";
import { registerScreen } from "../navigation/screens";
import { HoorseApp } from "../root";

const backs = signal(0);
registerScreen("history", () => (
  <View class="flex-1 bg-surface0" testID="back-header-screen">
    <BackHeader title="History" onBack={() => backs.set(backs() + 1)} />
    <Text>{`backs:${backs()}`}</Text>
  </View>
));

mount(() => <HoorseApp core={createFixtureCore()} />);