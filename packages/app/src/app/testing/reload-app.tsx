// Cmd+R reload harness: App.tsx's wiring (the shared core reloader over fixture Cores,
// watchAppState) with a probe showing the current Core's sequence, how often the reload flush
// ran, and the route. Each reload makes a fresh fixture Core (fresh stores and FakeTransport),
// so the probe's sequence is the observable proof the connections and stores were rebuilt. The
// factory also records, in Storage, the session views each Core's transport was sent
// (`@hoorse:reload/views`, "<coreSeq>:<sessionId>") and the sequence of disposed Cores
// (`@hoorse:reload/disposed`): the services outside the window content must follow the NEW Core.
// For src/app/reload.test.tsx.
import { mount, signal, Storage, Text, View } from "nsh";
import { readAppState, watchAppState, type Core } from "../../core";
import { createFixtureCore, fixtureTransport } from "../../core/fixtures";
import { withExtFixtures } from "../../core/ext/fixtures";
import { registerFeatures } from "../../features";
import { flushComposerDrafts } from "../../features/composer/draft";
import { captureReadingPositions } from "../../features/timeline";
import { createCoreReloader, registerReloadFlush, reloadApp, reloadGeneration } from "../lifecycle/reload";
import { Button } from "../../ui";
import { navigate, route } from "../navigation/router";
import { HoorseApp } from "../root";

const VIEWS_KEY = "@hoorse:reload/views";
const DISPOSED_KEY = "@hoorse:reload/disposed";
const LAST_ROUTE_KEY = "@hoorse:app/last-route";

const currentSeq = signal(0);
const flushes = signal(0);
const viewLog: string[] = [];
const disposedSeqs: number[] = [];
const seqByCore = new WeakMap<Core, number>();
let made = 0;
let failNextRegister = false;

// Every Core is built at one clock, so its chats keep their message ids across a reload, as a daemon's do (a kept
// reading place names its rows by id).
const FIXTURE_NOW = Date.now();

function makeCore(): Core {
  const seq = ++made;
  const core = createFixtureCore({ now: FIXTURE_NOW });
  seqByCore.set(core, seq);
  withExtFixtures(core);
  // The session views this Core's daemon was sent (OpenSessionRead acknowledges the open chat).
  fixtureTransport(core).addRoute((call) => {
    const match = /^\/api\/session\/([^/]+)\/view$/.exec(call.path);
    if (call.method === "POST" && match) {
      viewLog.push(`${seq}:${match[1]}`);
      void Storage.setItem(VIEWS_KEY, JSON.stringify(viewLog));
    }
    return undefined;
  });
  const dispose = core.dispose.bind(core);
  core.dispose = () => {
    disposedSeqs.push(seq);
    void Storage.setItem(DISPOSED_KEY, JSON.stringify(disposedSeqs));
    dispose();
  };
  return core;
}

// reloadApp awaits this before rebuilding; the probe counts it so a test can prove the flush ran
// (the draft's Storage write alone can also come from its 200 ms throttle timer).
registerReloadFlush(async () => {
  flushes.set(flushes() + 1);
  await flushComposerDrafts();
});
registerReloadFlush(captureReadingPositions);

const reloader = createCoreReloader({
  makeCore,
  registerFeatures: (core) => {
    // Test injection (the fail-register button): the next registration throws, as a feature
    // register function one day might. The reloader must roll the swap back.
    if (failNextRegister) {
      failNextRegister = false;
      throw new Error("injected register failure (reload harness)");
    }
    return registerFeatures(core);
  },
  seedAppState: (core) => core.setAppState(readAppState()),
  onCurrentChange: (core) => currentSeq.set(seqByCore.get(core) ?? 0),
});

function Probe() {
  const routeText = () => {
    const r = route();
    return `${r.kind}:${r.kind === "session" ? r.sessionId : ""}`;
  };
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2">
      <Text>{`cores:${currentSeq()} flushes:${flushes()} gen:${reloadGeneration()} route:${routeText()}`}</Text>
      <Button onPress={() => navigate({ kind: "session", hostId: "local", sessionId: "ses_fx_working" })}>Go working</Button>
      {/* A phone has no Cmd+R: the device tests reload through the same reloadApp the shortcut and the error boundary call. */}
      <Button testID="reload-now" onPress={() => void reloadApp()}>Reload now</Button>
      <Button testID="reload-go-review" onPress={() => navigate({ kind: "session", hostId: "local", sessionId: "ses_fx_review" })}>Go review</Button>
      <Button testID="reload-go-archived" onPress={() => navigate({ kind: "session", hostId: "local", sessionId: "ses_fx_review", archived: true })}>Go archived</Button>
      <Button testID="reload-clear-route" onPress={() => void Storage.removeItem(LAST_ROUTE_KEY)}>Clear route</Button>
      <Button testID="reload-fail-register" onPress={() => (failNextRegister = true)}>Fail next register</Button>
      <Button
        testID="reload-nudge-timeline"
        onPress={() =>
          void fixtureTransport(reloader.current()).streamTurn("ses_fx_timeline", { prompt: "Another pass.", tool: false })
        }
      >
        Nudge timeline
      </Button>
    </View>
  );
}

function Root() {
  // The app-state effect lives as long as the app; the proxy follows the Core a reload swaps in.
  watchAppState({ setAppState: (state) => reloader.current().setAppState(state) });
  return (
    <HoorseApp core={reloader.current()} recreateCore={() => reloader.recreate()}>
      <Probe />
    </HoorseApp>
  );
}

mount(() => <Root />);