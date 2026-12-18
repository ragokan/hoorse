// The whole app over a fixture host whose catalog and chat pages live in NSH Storage, as on a phone or the web: a
// first run (online) saves them, a second run on the saved Storage is a cold launch. For src/app/offline.test.tsx.
// Storage "@hoorse:dev/offline-start": "online" (default) or "offline" (the host is unreachable from the first frame).
// Storage "@hoorse:dev/offline-trustme": "1" registers Trustme's runtime and a fake household daemon (people, agents).
// Storage "@hoorse:dev/offline-person": the person the fake household daemon answers as (default "alex").
// The hidden #offline-go-offline / #offline-go-online buttons flip the host's link, as a lost or returning network does;
// #offline-daemon-stop / #offline-daemon-start drop the event stream too, and the stream comes back with a restart reset.
import { mount, platform, Storage, View } from "nsh";
import { coreFromStores } from "../../core/core";
import { createKeptStore } from "../../core/cache/kept-store";
import { createReplicaStore } from "../../core/cache/replica-store";
import { storageTailStorage } from "../../core/cache/tail-storage";
import { createTailStore } from "../../core/cache/tail-store";
import { withExtFixtures } from "../../core/ext/fixtures";
import { buildFixture, FakeLink, FakeTransport, FOLDERS, fixtureIds } from "../../core/fixtures";
import type { HostEntry } from "../../core/hosts/registry";
import { HostStore } from "../../core/stores/host-store";
import { SidebarPrefs } from "../../core/stores/sidebar";
import { registerFeatures } from "../../features";
import type { AgentView } from "../../trustme/agents/types";
import { registerTrustme, registerTrustmeSidebar } from "../../trustme/agents/runtime";
import { Button } from "../../ui";
import { HoorseApp } from "../root";

export const START_KEY = "@hoorse:dev/offline-start";
export const TRUSTME_KEY = "@hoorse:dev/offline-trustme";
export const PERSON_KEY = "@hoorse:dev/offline-person";
/** The fixture's clock, kept in Storage: every run on the same Storage builds the same session times, as one host's would. */
const NOW_KEY = "@hoorse:dev/offline-now";
export const HOST_ID = "remote";

const CONTROL = "absolute left-0 top-0 h-px w-px opacity-0";

/** The network: nothing answers while it is down, as a real connection refuses a call at once. */
const network = { up: true };

class UnreachableTransport extends FakeTransport {
  override async call(...args: Parameters<FakeTransport["call"]>) {
    if (!network.up) throw Object.assign(new Error("Host disconnected"), { code: "connection_lost" });
    return super.call(...args);
  }
}

/** A link that stays offline however often the app asks it to retry, until the test lets the network come back. */
class UnreachableLink extends FakeLink {
  override retry() {
    if (network.up) super.retry();
  }
  override async connect() {
    if (network.up) await super.connect();
  }
  override async close() {
    network.up = false;
    await super.close();
  }
}

async function start() {
  void Storage.setItem("harness.platform", platform.os);
  const [startState, trustme, person, kept] = await Promise.all([
    Storage.getItem(START_KEY),
    Storage.getItem(TRUSTME_KEY),
    Storage.getItem(PERSON_KEY),
    Storage.getItem(NOW_KEY),
  ]);
  const now = Number(kept) || Date.now();
  if (!kept) void Storage.setItem(NOW_KEY, String(now));
  const storage = storageTailStorage();
  network.up = startState !== "offline";
  const transport = new UnreachableTransport(buildFixture(now), { streamDelayMs: 1 });
  const entry: HostEntry = { id: HOST_ID, kind: "remote", label: "Studio", url: "ws://studio.local:3737/ws" };
  const link = new UnreachableLink(transport, { status: startState === "offline" ? "offline" : "online", hostname: "studio" });
  const host = new HostStore(HOST_ID, () => entry, link, {
    tails: createTailStore({ storage, key: HOST_ID }),
    replica: createReplicaStore(storage, HOST_ID),
    kept: createKeptStore(storage, HOST_ID),
  });
  const core = coreFromStores({ stores: [host], sidebar: new SidebarPrefs(false), fixture: true });
  withExtFixtures(core);
  if (trustme === "1") installHousehold(transport, person ?? "alex");
  registerFeatures(core);
  if (trustme === "1") {
    registerTrustme(core);
    registerTrustmeSidebar();
  }
  mount(() => (
    <HoorseApp core={core}>
      <View class={CONTROL}>
        <Button
          testID="offline-go-offline"
          onPress={() => {
            network.up = false;
            link.setStatus("offline");
          }}
        >
          Offline
        </Button>
        <Button
          testID="offline-go-online"
          onPress={() => {
            network.up = true;
            link.setStatus("online");
          }}
        >
          Online
        </Button>
        <Button
          testID="offline-daemon-stop"
          onPress={() => {
            network.up = false;
            transport.frame({ type: "disconnected" });
            link.setStatus("offline");
          }}
        >
          Daemon stops
        </Button>
        <Button
          testID="offline-daemon-start"
          onPress={() => {
            network.up = true;
            link.setStatus("online");
            transport.frame({ type: "reset", reason: "restart" });
          }}
        >
          Daemon starts again
        </Button>
      </View>
    </HoorseApp>
  ));
}

/** The household daemon's two reads the Dashboard needs (trustme.people.list, trustme.agents.list). */
function installHousehold(transport: FakeTransport, me: string) {
  const people = [
    { id: "alex", name: "Alex", seesAll: true },
    { id: "robin", name: "Robin", seesAll: false },
  ];
  const agents: AgentView[] = [
    { directory: FOLDERS.aurora, name: "Aurora Helper", icon: { color: "orange" }, owner: "alex", sharedWith: ["robin"], mainSessionId: fixtureIds.idle, activity: { running: false, needsYou: 0, unread: 0 } },
    { directory: FOLDERS.harbor, name: "Harbor Assistant", icon: { color: "teal" }, owner: "alex", sharedWith: [], mainSessionId: fixtureIds.needsPermission, activity: { running: false, needsYou: 1, unread: 0 } },
    { directory: FOLDERS.lab, name: "Signal Lab", icon: { color: "violet" }, owner: "alex", sharedWith: ["robin"], mainSessionId: fixtureIds.working, activity: { running: true, needsYou: 0, unread: 0 } },
  ];
  transport.addRpcHandler(async (method) => {
    if (method === "trustme.people.list") return { output: { payload: { me, people } } };
    if (method === "trustme.agents.list")
      return { output: { payload: { agents: agents.filter((agent) => agent.owner === me || agent.sharedWith.includes(me)) } } };
    return undefined;
  });
}

void start();
