// Throwaway entry for preload-desktop.test.ts: core.ts runs createCore() on this platform, records
// whether a host's preload opens its tail store (local vs remote), reports Low Data Mode through
// preloadEnvironment, and starts a fixture host's preload when pressed.
import { Text, View, mount, signal } from "nsh";
import { Button } from "../../ui";
import { createCore } from "../core";
import { createFixtureCore, fixtureTransport } from "../fixtures";
import { memoryTailStorage } from "./tail-storage";
import { preloadEnvironment } from "./preload";

const storage = memoryTailStorage();
const localIndexReads = signal(0);
const remoteIndexReads = signal(0);
const getItem = storage.getItem;
storage.getItem = (key) => {
  if (key === "opencode-tails:local:index") localIndexReads.update((count) => count + 1);
  else if (key.startsWith("opencode-tails:host_") && key.endsWith(":index")) remoteIndexReads.update((count) => count + 1);
  return getItem(key);
};
const core = createCore({ autoConnect: false, includeLocal: true, persist: false, tails: { storage } });
const added = signal("PENDING");
void core.registry.upsertHost({ serverId: "srv_preload_probe", url: "127.0.0.1:9" }, { localServerId: null }).then(
  ({ entry }) => added.set(`ADDED ${entry.id}`),
  (error: unknown) => added.set(`ERROR ${String(error)}`),
);

const fixture = createFixtureCore({ offlineHost: false, tails: memoryTailStorage() });
const fixtureHost = fixture.host("local")!;
const fake = fixtureTransport(fixture);
const pages = signal(0);
const call = fake.call.bind(fake);
fake.call = async (input, options) => {
  const result = await call(input, options);
  if (input.method === "GET" && /\/session\/[^/]+\/message$/.test(input.path)) pages.update((count) => count + 1);
  return result;
};
let started = false;
function startFixturePreload() {
  if (started) return;
  started = true;
  fixtureHost.startPreload({ ...preloadEnvironment, lastInteraction: () => -Infinity });
}

function Probe() {
  return (
    <View class="flex-1 bg-background p-4 gap-2">
      <Text testID="starts">{() => `STARTS local=${localIndexReads()} remote=${remoteIndexReads()} ${added()}`}</Text>
      <Text testID="reduced">{() => (preloadEnvironment.reducedData() ? "REDUCED yes" : "REDUCED no")}</Text>
      <Text testID="fixture">{() => `FIXTURE ${fixtureHost.phase()} PAGES ${pages()}`}</Text>
      <Button testID="start-preload" onPress={startFixturePreload}>
        Start preload
      </Button>
    </View>
  );
}

mount(Probe);
