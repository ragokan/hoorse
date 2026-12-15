// Dev entry for the chat history's flick-to-dismiss gesture (timeline.keyboard-dismiss.test.tsx): the long timeline
// fixture on a phone, with a software keyboard that is always up. A headless drag moves 10 points a frame (0.6
// points/ms, under the 1.5 threshold), so the "flick" button runs the gesture's clock four times fast. Dismissals are
// counted on screen.
//   nsh test src/features/timeline/dev/timeline.keyboard-dismiss.test.tsx
import { cleanup, mount, signal, Text, View } from "nsh";
import { fixtureIds } from "../../../core/fixtures/index";
import { AppearanceProvider } from "../../../ui/appearance";
import { AgentStreamView } from "../stream/agent-stream-view";
import { ScrollKeyboardDismissContext, type ScrollKeyboardDismissEnv } from "../stream/scroll-keyboard-dismiss/use-scroll-keyboard-dismiss";
import { createTimelineViewState, type TimelineEnvironment } from "../view-state";
import { createTimelineFixture } from "./fixture";

const { core } = createTimelineFixture();
/** How many times the gesture's clock runs fast: 1 for a drag as headless runs it. */
const speed = signal(1);
const dismissals = signal(0);
/** The software keyboard covers this many points, all the time. */
const KEYBOARD_SHIFT = 300;

const keyboard: ScrollKeyboardDismissEnv = {
  now: () => performance.now() / speed(),
  shift: () => KEYBOARD_SHIFT,
  dismiss: () => dismissals.set(dismissals() + 1),
};

function TimelinePage(props: { sessionID: string; testID: string }) {
  const host = core.host("local")!;
  const timeline = host.openSession(props.sessionID);
  cleanup(() => timeline.release());
  const env: TimelineEnvironment = {
    host,
    timeline,
    view: createTimelineViewState(),
    cwd: () => host.session(props.sessionID)?.location.directory,
    writable: () => true,
  };
  return (
    <View class="flex-1" testID={props.testID}>
      <AgentStreamView env={env} />
    </View>
  );
}

mount(() => (
  <AppearanceProvider>
    <ScrollKeyboardDismissContext.Provider value={keyboard}>
      <View class="flex-1 bg-surface0">
        <View class="h-9 flex-row items-center gap-2 px-3">
          <View testID="dev-speed-drag" class="rounded-md bg-surface2 px-2 py-1" onPress={() => speed.set(1)}>
            <Text class="text-foreground">drag</Text>
          </View>
          <View testID="dev-speed-flick" class="rounded-md bg-surface2 px-2 py-1" onPress={() => speed.set(4)}>
            <Text class="text-foreground">flick</Text>
          </View>
          <Text testID="dev-dismissals" class="text-foreground">{`dismissals: ${dismissals()}`}</Text>
        </View>
        <TimelinePage sessionID={fixtureIds.longTimeline} testID="page-timeline" />
      </View>
    </ScrollKeyboardDismissContext.Provider>
  </AppearanceProvider>
));
