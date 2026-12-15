// A throwing screen under the production app root, with a fixture Core for each generation.
import { cleanup, mount, signal, Text, View } from "nsh";
import { HoorseApp } from "../root";
import { createFixtureCore } from "../../core/fixtures";
import { Button } from "../../ui";

const crashing = signal(false);
const generation = signal(0);

function CrashNow(): never {
  throw new Error("probe crash");
}

function Thrower() {
  return (
    <If when={!crashing()} else={<CrashNow />}>
      <View class="flex-1 items-center justify-center">
        <Text>{`Core generation ${generation()}`}</Text>
        <Button testID="crash-now" onPress={() => crashing.set(true)}>
          Crash
        </Button>
      </View>
    </If>
  );
}

mount(() => {
  let core = createFixtureCore({ offlineHost: false });
  cleanup(() => core.dispose());
  return (
    <HoorseApp core={core} recreateCore={() => {
      core = createFixtureCore({ offlineHost: false });
      crashing.set(false);
      generation.update((value) => value + 1);
      return core;
    }}>
      <Thrower />
    </HoorseApp>
  );
});
