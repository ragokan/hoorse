// Cmd+R reload harness for a REMOTE last-session selection: App.tsx's wiring (the shared core
// reloader over fixture Cores) where each Core's registry loads its remote host asynchronously —
// the host list starts with only this Mac's daemon, and the outdated remote ("Lab") joins it a
// few ms later, just before the registry's ready promise resolves, as the real HostRegistry.load()
// emits its loaded hosts (Core.reconcile adds their stores) before ready resolves. A selection
// naming the remote must survive the swap: between the old Core's disposal and the new Core's
// load, registryLoaded must not read true against a host list that has no remote yet.
// For src/app/reload.test.tsx ("a remote-host selection survives a reload…").
import { mount, signal, Text, View } from "nsh";
import { readAppState, watchAppState, type Core, type HostRegistry } from "../../core";
import { withExtFixtures } from "../../core/ext/fixtures";
import { registerFeatures } from "../../features";
import { outdatedRemoteCore } from "../../features/sidebar/dev/outdated-remote";
import { createCoreReloader } from "../lifecycle/reload";
import { HoorseApp } from "../root";

const LOAD_MS = 30;

const currentSeq = signal(0);
const seqByCore = new WeakMap<Core, number>();
let made = 0;

function makeCore(): Core {
  const seq = ++made;
  const base = outdatedRemoteCore("live");
  const local = base.host("local")!;
  const remote = base.host("remote")!;
  const hostsSignal = signal([local]);
  let disposed = false;
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const core: Core = {
    registry: { ready } as unknown as HostRegistry,
    hosts: () => hostsSignal(),
    host: (id) => hostsSignal().find((host) => host.id === id),
    sidebar: base.sidebar,
    fixture: true,
    setAppState: (state) => base.setAppState(state),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const host of [local, remote]) host.dispose();
      hostsSignal.set([]);
    },
  };
  seqByCore.set(core, seq);
  withExtFixtures(core);
  // The registry load, a few ms on: the remote joins the host list, then ready resolves.
  setTimeout(() => {
    if (disposed) return;
    hostsSignal.set([local, remote]);
    resolveReady();
  }, LOAD_MS);
  return core;
}

const reloader = createCoreReloader({
  makeCore,
  registerFeatures: (core) => registerFeatures(core),
  seedAppState: (core) => core.setAppState(readAppState()),
  onCurrentChange: (core) => currentSeq.set(seqByCore.get(core) ?? 0),
});

function Probe() {
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2">
      <Text>{"cores:" + currentSeq()}</Text>
    </View>
  );
}

function Root() {
  watchAppState({ setAppState: (state) => reloader.current().setAppState(state) });
  return (
    <HoorseApp core={reloader.current()} recreateCore={() => reloader.recreate()}>
      <Probe />
    </HoorseApp>
  );
}

mount(() => <Root />);
