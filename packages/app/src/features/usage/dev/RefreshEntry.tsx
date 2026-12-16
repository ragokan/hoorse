// Probes for the Usage cards' own Refresh (refresh.test.tsx): the two cards (OpenCode, OpenDesign) over the
// ext fixture host, outside the Usage modal (its panel would cover the probes), with each source's reads counted and
// controls that change, fail, heal or hold its answers:
//   "probe-<source>-change": the source answers changed figures from its next read on;
//   "probe-<source>-fail": its reads fail; "probe-<source>-heal": its reads answer the original figures again;
//   "probe-<source>-drop": its next read fails with a dropped connection (transient: the source reads again on its own);
//   "probe-<source>-hold": its reads wait until "probe-release" (then they answer what they would have);
//   "probe-offline" / "probe-online": the host's link goes down and comes back.
// "probe-reads" counts the reads: "opencode:N opendesign:N".
// The cards sit in a 640 pt column at the left; the probes at the top right.
import { mount, signal, untracked, View } from "nsh";
import { HoorseApp } from "../../../app";
import { createFixtureCore, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import { extFixture, fixtureOpenCodeLimits, fixtureOpenDesignQuota, withExtFixtures } from "../../../core/ext/fixtures";
import { Button, UiText } from "../../../ui";
import { OpenCodeSection, useOpenCodeUsage } from "../opencode";
import { OpenDesignSection, useOpenDesignUsage } from "../opendesign";

type Source = "opencode" | "opendesign";
const SOURCES: readonly Source[] = ["opencode", "opendesign"];

const core = createFixtureCore({ offlineHost: false });
withExtFixtures(core);
const fixture = extFixture(core);
const transport = fixtureTransport(core);
const daemon = fixture.daemon;

const OPENCODE = fixtureOpenCodeLimits();
const OPENCODE_CHANGED = { ...OPENCODE, go: { ...OPENCODE.go, rolling: { ...OPENCODE.go.rolling, percent: 50 } } };
const OPENDESIGN = fixtureOpenDesignQuota();
// The 5-hour window at 10,000 of 50,000 credits: 20% used (the fixture's 7%).
const OPENDESIGN_CHANGED = {
  ...OPENDESIGN,
  windows: OPENDESIGN.windows.map((window, index) => (index === 0 ? { ...window, used: 10_000, remaining: 40_000 } : window)),
};

/** The next read of a source fails with a dropped connection, once. */
const dropNext: Record<Source, boolean> = { opencode: false, opendesign: false };
const dropped = () => Object.assign(new Error("Connection lost"), { code: "connection_lost" });

const opencodeReads = signal(0);
const opendesignReads = signal(0);

interface Gate {
  promise: Promise<void>;
  open: () => void;
}
const gates: Partial<Record<Source, Gate>> = {};
function deferred(): Gate {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

// The answers each source gives from now on.
const answers: Record<Source, { change: () => void; fail: () => void; heal: () => void }> = {
  opencode: {
    change: () => (transport.openCodeUsageLimits = OPENCODE_CHANGED),
    fail: () => (transport.openCodeUsageLimits = new Error("OpenCode usage read failed")),
    heal: () => (transport.openCodeUsageLimits = OPENCODE),
  },
  opendesign: {
    change: () => (daemon.opendesign = { kind: "quota", quota: OPENDESIGN_CHANGED }),
    fail: () => (daemon.opendesign = "error"),
    heal: () => (daemon.opendesign = { kind: "quota", quota: OPENDESIGN }),
  },
};
transport.openCodeUsageLimits = OPENCODE;
daemon.opendesign = { kind: "quota", quota: OPENDESIGN };

transport.addRoute(async (call, next) => {
  if (call.method !== "GET" || call.path !== "/api/experimental/usage/limits") return undefined;
  opencodeReads.set(untracked(opencodeReads) + 1);
  await gates.opencode?.promise;
  if (dropNext.opencode) {
    dropNext.opencode = false;
    throw dropped();
  }
  return next();
});
const readOpenDesign = daemon.getOpenDesignUsage.bind(daemon);
daemon.getOpenDesignUsage = async () => {
  opendesignReads.set(untracked(opendesignReads) + 1);
  await gates.opendesign?.promise;
  if (dropNext.opendesign) {
    dropNext.opendesign = false;
    throw dropped();
  }
  return readOpenDesign();
};

/** Fixed width, top right: clear of the modal's panel (640 wide, centred), so every control stays pressable. */
function Probe() {
  return (
    <View class="absolute top-2 right-2 gap-1 bg-surface1 p-2" style={{ width: 224 }} testID="probe">
      <UiText size="sm" numberOfLines={1} testID="probe-reads">{`opencode:${opencodeReads()} opendesign:${opendesignReads()}`}</UiText>
      <Each of={[...SOURCES]} key={(source) => source}>
        {(source) => (
          <View class="gap-1">
            <View class="flex-row gap-1">
              <Button size="sm" variant="outline" testID={`probe-${source()}-change`} onPress={() => answers[source()].change()}>
                Change
              </Button>
              <Button size="sm" variant="outline" testID={`probe-${source()}-fail`} onPress={() => answers[source()].fail()}>
                Fail
              </Button>
            </View>
            <View class="flex-row gap-1">
              <Button size="sm" variant="outline" testID={`probe-${source()}-heal`} onPress={() => answers[source()].heal()}>
                Heal
              </Button>
              <Button
                size="sm"
                variant="outline"
                testID={`probe-${source()}-drop`}
                onPress={() => {
                  dropNext[source()] = true;
                }}
              >
                Drop
              </Button>
              <Button
                size="sm"
                variant="outline"
                testID={`probe-${source()}-hold`}
                onPress={() => {
                  gates[source()] = deferred();
                }}
              >
                Hold
              </Button>
            </View>
          </View>
        )}
      </Each>
      <View class="flex-row gap-1">
        <Button size="sm" variant="outline" testID="probe-offline" onPress={() => fixtureLink(core).setStatus("offline")}>
          Offline
        </Button>
        <Button size="sm" variant="outline" testID="probe-online" onPress={() => fixtureLink(core).setStatus("online")}>
          Online
        </Button>
      </View>
      <Button
        size="sm"
        variant="outline"
        testID="probe-release"
        onPress={() => {
          for (const source of SOURCES) gates[source]?.open();
          for (const source of SOURCES) delete gates[source];
        }}
      >
        Release
      </Button>
    </View>
  );
}

/** The two cards as the Usage modal mounts them, with the same hooks (useOpenCodeUsage and the rest). */
function Cards() {
  const host = core.host("local")!;
  const openCode = useOpenCodeUsage(host);
  const openDesign = useOpenDesignUsage(host);
  return (
    <View class="gap-3 p-4" style={{ width: 640 }} testID="cards">
      <OpenCodeSection state={openCode.state} refresh={openCode.refresh} />
      <OpenDesignSection state={openDesign.state} refresh={openDesign.refresh} />
    </View>
  );
}

mount(() => (
  <HoorseApp core={core}>
    <Cards />
    <Probe />
  </HoorseApp>
));
