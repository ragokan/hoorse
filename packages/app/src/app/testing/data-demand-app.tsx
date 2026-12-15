// Probes for pausing data demand (window/data-demand.ts) inside the fixture app. For
// src/app/data-demand.test.tsx.
import { mount, signal, Text, untracked, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { Button } from "../../ui";
import { rememberLastRoute } from "../navigation/router";
import { HoorseApp } from "../root";
import { pollWhileAppDataActive, retainWhileAppDataActive, whileAppDataActive } from "../window/data-demand";

const starts = signal(0);
const stops = signal(0);
const retained = signal(0);
const polls = signal(0);
const activePolls = signal(0);
const gated = signal(0);
const wanted = signal(true);
const mounted = signal(true);
const bump = (s: { (): number; set(v: number): void }) => s.set(untracked(s) + 1);

const resource = {
  retain() {
    bump(retained);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      retained.set(untracked(retained) - 1);
    };
  },
};

function Readers() {
  whileAppDataActive(() => {
    bump(starts);
    return () => bump(stops);
  });
  retainWhileAppDataActive(resource);
  pollWhileAppDataActive(() => bump(polls), 100);
  pollWhileAppDataActive(() => bump(activePolls), 100, { actively: true });
  whileAppDataActive(
    () => {
      gated.set(1);
      return () => gated.set(0);
    },
    { when: () => wanted() },
  );
  return <Text testID="readers">readers</Text>;
}

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2">
      <Text>{`demand starts:${starts()} stops:${stops()} retained:${retained()} gated:${gated()}`}</Text>
      <Text>{`polls:${polls()} active:${activePolls()}`}</Text>
      <Button testID="toggle-when" onPress={() => wanted.set(!wanted())}>When</Button>
      <Button testID="unmount" onPress={() => mounted.set(false)}>Unmount</Button>
      <Button
        testID="remember-archived"
        onPress={() => rememberLastRoute({ kind: "session", hostId: "local", sessionId: "ses_fx_idle", archived: true })}
      >
        Remember
      </Button>
      <If when={mounted()}>
        <Readers />
      </If>
    </View>
  </HoorseApp>
));